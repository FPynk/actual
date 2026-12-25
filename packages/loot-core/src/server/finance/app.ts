import * as asyncStorage from '#platform/server/asyncStorage';
import { fetch } from '#platform/server/fetch';
import { createApp } from '#server/app';
import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { mutator } from '#server/mutators';
import * as prefs from '#server/prefs';
import { createSchedule, updateSchedule } from '#server/schedules/app';
import { getServer } from '#server/server-config';
import { batchMessages } from '#server/sync';
import { mergeTransactions } from '#server/transactions/merge';
import { undoable, undoAmazonAttachmentBatch, withUndo } from '#server/undo';
import {
  withFinanceReviewDecision,
  withoutFinanceReviewDecision,
} from '#shared/finance-metadata';
import {
  isReconciliationScoreThreshold,
  qualifiesForReconciliationScoreMerge,
} from '#shared/finance/reconciliation-score';
import {
  detectRecurringPayments,
  validateRecurringPaymentCandidateForApply,
} from '#shared/finance/recurring-detector';
import type {
  RecurringPaymentCadence,
  RecurringPaymentSchedule,
  RecurringPaymentTransaction,
} from '#shared/finance/recurring-detector';
import { q } from '#shared/query';
import type {
  FinanceCategorizationModelList,
  FinanceCategorizationRequest,
  FinanceCategorizationResponse,
  FinanceCategorizationStatus,
  FinanceReviewDecision,
  FinanceReviewDecisionRecord,
  NativeReconciliationCandidate,
} from '#types/finance';
import type {
  PayeeEntity,
  RecurConfig,
  RuleConditionEntity,
  ScheduleEntity,
  TransactionEntity,
} from '#types/models';

import { applyAmazonAttachments } from './amazon-attachments';
import { applyFinanceCategorization } from './categorization';
import {
  listNativeReconciliationCandidates,
  maximumReconciliationCandidates,
  scoreNativeReconciliationPair,
} from './reconciliation';

type ReconciliationDecision = 'merge' | 'keep-both' | 'deferred';
type ReconciliationSelection = Pick<
  NativeReconciliationCandidate,
  'candidateKey' | 'fingerprint'
>;

export function isReconciliationDecision(
  value: unknown,
): value is ReconciliationDecision {
  return value === 'merge' || value === 'keep-both' || value === 'deferred';
}

export type FinanceHandlers = {
  'finance/amazon-attachments-apply': typeof applyAmazonAttachments;
  'finance/amazon-attachments-undo': typeof undoAmazonAttachments;
  'finance/reconciliation-list': typeof listNativeReconciliationCandidates;
  'finance/reconciliation-decide': typeof decideNativeReconciliationCandidate;
  'finance/reconciliation-merge-batch': typeof mergeNativeReconciliationBatch;
  'finance/reconciliation-merge-by-score': typeof mergeNativeReconciliationByScore;
  'finance/recurring/get-decisions': typeof getRecurringReviewDecisions;
  'finance/recurring/save-decision': typeof saveRecurringReviewDecision;
  'finance/recurring/reopen-decision': typeof reopenRecurringReviewDecision;
  'finance/recurring/apply': typeof applyRecurringPaymentCandidate;
  'finance-categorization-status': typeof getCategorizationStatus;
  'finance-categorization-models': typeof getCategorizationModels;
  'finance-categorize': typeof categorizeTransactions;
  'finance-categorization-api-key-set': typeof setCategorizationApiKey;
  'finance-categorization-apply': typeof applyFinanceCategorization;
};

type FinanceRequestError = { error: string };

async function financeRequest<ResponseData>(
  path: string,
  method: string,
  body?: unknown,
): Promise<ResponseData | FinanceRequestError> {
  const userToken = await asyncStorage.getItem('user-token');
  const server = getServer();
  const fileId = prefs.getPrefs()?.cloudFileId;
  if (!userToken || !server || !fileId) {
    return { error: 'unavailable' };
  }

  try {
    const response = await fetch(`${server.BASE_SERVER}/finance${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-ACTUAL-TOKEN': userToken,
        'X-Actual-File-Id': fileId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) : null;
    if (!response.ok || payload?.status !== 'ok') {
      return { error: payload?.reason || 'request-failed' };
    }
    return payload.data;
  } catch {
    return { error: 'network-failure' };
  }
}

async function getCategorizationStatus() {
  return await financeRequest<FinanceCategorizationStatus>('/status', 'GET');
}

async function getCategorizationModels({
  refresh = false,
}: {
  refresh?: boolean;
} = {}) {
  return await financeRequest<FinanceCategorizationModelList>(
    refresh ? '/models?refresh=1' : '/models',
    'GET',
  );
}

async function categorizeTransactions(request: FinanceCategorizationRequest) {
  return await financeRequest<FinanceCategorizationResponse>(
    '/categorize',
    'POST',
    request,
  );
}

async function setCategorizationApiKey({ value }: { value: string | null }) {
  const userToken = await asyncStorage.getItem('user-token');
  const server = getServer();
  const fileId = prefs.getPrefs()?.cloudFileId;
  if (!userToken || !server || !fileId) {
    return { error: 'unavailable' };
  }

  const normalizedValue = value?.trim() ?? null;
  if (value !== null && !normalizedValue) {
    return { error: 'invalid-api-key' };
  }

  try {
    const response = await fetch(
      normalizedValue === null
        ? `${server.BASE_SERVER}/secret/openai_apiKey`
        : `${server.BASE_SERVER}/secret`,
      {
        method: normalizedValue === null ? 'DELETE' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ACTUAL-TOKEN': userToken,
          'X-Actual-File-Id': fileId,
        },
        body: JSON.stringify(
          normalizedValue === null
            ? {}
            : { name: 'openai_apiKey', value: normalizedValue },
        ),
      },
    );
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      return { error: payload?.reason || 'request-failed' };
    }
    return { success: true };
  } catch {
    return { error: 'network-failure' };
  }
}

async function decideNativeReconciliationCandidate({
  candidateKey,
  fingerprint,
  decision,
}: {
  candidateKey: string;
  fingerprint: string;
  decision: ReconciliationDecision;
}) {
  if (!isReconciliationDecision(decision)) {
    throw new Error('Invalid reconciliation decision.');
  }

  const candidates = await listNativeReconciliationCandidates();
  const candidate = candidates.find(
    currentCandidate => currentCandidate.candidateKey === candidateKey,
  );
  if (!candidate || candidate.fingerprint !== fingerprint) {
    return { status: 'stale' as const };
  }

  const pair = await getFreshReconciliationPair(candidate);
  if (!pair) {
    return { status: 'stale' as const };
  }

  if (decision === 'merge') {
    const keptTransactionId = await mergeReconciliationPair(pair);
    return { status: 'merged' as const, keptTransactionId };
  }

  const storedDecision: FinanceReviewDecision =
    decision === 'keep-both' ? 'keep-both' : 'deferred';
  await prefs.saveFinanceMetadata(
    withFinanceReviewDecision(prefs.getFinanceMetadata(), {
      candidateKey,
      decision: storedDecision,
      feature: 'reconciliation',
      updatedAt: new Date().toISOString(),
    }),
  );
  return { status: storedDecision };
}

async function getFreshReconciliationPair(
  candidate: NativeReconciliationCandidate,
) {
  const [left, right] = await Promise.all(
    candidate.transactionIds.map(transactionId =>
      db.getTransaction(transactionId),
    ),
  );
  if (!left || !right) {
    return null;
  }

  const payeeIds = [left.payee, right.payee].filter(
    (payeeId): payeeId is string => Boolean(payeeId),
  );
  const payees = await Promise.all(
    payeeIds.map(payeeId => db.getPayee(payeeId)),
  );
  const freshCandidate = scoreNativeReconciliationPair(
    left,
    right,
    new Map(
      payees
        .filter(payee => payee !== null && payee !== undefined)
        .map(payee => [payee.id, payee.name]),
    ),
  );
  if (
    !freshCandidate ||
    freshCandidate.candidateKey !== candidate.candidateKey ||
    freshCandidate.fingerprint !== candidate.fingerprint
  ) {
    return null;
  }

  return [left, right] as const;
}

function mergeReconciliationPair(
  pair: readonly [TransactionEntity, TransactionEntity],
) {
  const [left, right] = pair;
  const leftHasImportEvidence = Boolean(
    left.imported_id || left.imported_payee,
  );
  const rightHasImportEvidence = Boolean(
    right.imported_id || right.imported_payee,
  );
  const preferredFieldsTransactionId =
    leftHasImportEvidence === rightHasImportEvidence
      ? undefined
      : leftHasImportEvidence
        ? right.id
        : left.id;
  return mergeTransactions(
    pair.map(({ id }) => ({ id })),
    {
      preferredFieldsTransactionId,
    },
  );
}

function mergeNativeReconciliationBatch(
  selections: readonly ReconciliationSelection[],
) {
  return applyNativeReconciliationBatch(selections);
}

async function mergeNativeReconciliationByScore(request: {
  minimumScore: number;
  selections: readonly ReconciliationSelection[];
}) {
  if (!isReconciliationScoreThreshold(request?.minimumScore)) {
    return { status: 'invalid' as const };
  }
  return applyNativeReconciliationBatch(
    request.selections,
    request.minimumScore,
  );
}

async function applyNativeReconciliationBatch(
  selections: readonly ReconciliationSelection[],
  minimumScore?: number,
) {
  if (
    !Array.isArray(selections) ||
    selections.length === 0 ||
    selections.length > maximumReconciliationCandidates ||
    selections.some(
      selection =>
        typeof selection?.candidateKey !== 'string' ||
        typeof selection.fingerprint !== 'string',
    )
  ) {
    return { status: 'invalid' as const };
  }

  const candidates = new Map(
    (await listNativeReconciliationCandidates()).map(candidate => [
      candidate.candidateKey,
      candidate,
    ]),
  );
  const selectedTransactionIds = new Set<string>();
  const pairs: Array<readonly [TransactionEntity, TransactionEntity]> = [];
  for (const { candidateKey, fingerprint } of selections) {
    const candidate = candidates.get(candidateKey);
    if (
      !candidate ||
      candidate.fingerprint !== fingerprint ||
      (minimumScore !== undefined &&
        !qualifiesForReconciliationScoreMerge(candidate, minimumScore))
    ) {
      return { status: 'stale' as const };
    }
    if (candidate.transactionIds.some(id => selectedTransactionIds.has(id))) {
      return { status: 'conflict' as const };
    }
    const pair = await getFreshReconciliationPair(candidate);
    if (!pair) {
      return { status: 'stale' as const };
    }
    candidate.transactionIds.forEach(id => selectedTransactionIds.add(id));
    pairs.push(pair);
  }

  await withUndo(() =>
    batchMessages(async () => {
      for (const pair of pairs) {
        await mergeReconciliationPair(pair);
      }
    }),
  );
  return { status: 'merged' as const, count: pairs.length };
}

export const app = createApp<FinanceHandlers>();

app.method('finance/amazon-attachments-apply', mutator(applyAmazonAttachments));
async function undoAmazonAttachments({ token }: { token: string }) {
  return { undone: await undoAmazonAttachmentBatch(token) };
}
app.method('finance/amazon-attachments-undo', mutator(undoAmazonAttachments));

app.method('finance/reconciliation-list', listNativeReconciliationCandidates);
app.method(
  'finance/reconciliation-decide',
  mutator(undoable(decideNativeReconciliationCandidate)),
);
app.method(
  'finance/reconciliation-merge-batch',
  mutator(mergeNativeReconciliationBatch),
);
app.method(
  'finance/reconciliation-merge-by-score',
  mutator(mergeNativeReconciliationByScore),
);

const recurringReviewDecisions = ['deferred', 'rejected', 'applied'] as const;
const maximumCandidateKeyLength = 256;
const maximumEvidenceFingerprintLength = 65_536;

type RecurringReviewDecision = (typeof recurringReviewDecisions)[number];

export type RecurringReviewDecisionRecord = FinanceReviewDecisionRecord &
  Readonly<{
    decision: RecurringReviewDecision;
    feature: 'recurring';
  }>;

type ApplyRecurringPaymentResult =
  | Readonly<{
      status: 'created' | 'updated';
      scheduleId: string;
    }>
  | Readonly<{
      status:
        | 'stale'
        | 'blocked-reconciled'
        | 'blocked-ambiguous-cadence'
        | 'blocked-ambiguous-schedules';
    }>;

export async function getRecurringReviewDecisions(): Promise<
  readonly RecurringReviewDecisionRecord[]
> {
  return prefs
    .getFinanceMetadata()
    .reviewDecisions.filter(
      (decision): decision is RecurringReviewDecisionRecord =>
        decision.feature === 'recurring' &&
        isRecurringReviewDecision(decision.decision),
    );
}

export async function saveRecurringReviewDecision({
  candidateKey,
  decision,
}: {
  candidateKey: string;
  decision: RecurringReviewDecision;
}): Promise<RecurringReviewDecisionRecord> {
  assertCandidateKey(candidateKey);
  if (!isRecurringReviewDecision(decision)) {
    throw new Error('Invalid recurring review decision.');
  }

  const record = {
    candidateKey,
    decision,
    feature: 'recurring',
    updatedAt: new Date().toISOString(),
  } satisfies RecurringReviewDecisionRecord;
  const finance = withFinanceReviewDecision(prefs.getFinanceMetadata(), record);
  await prefs.saveFinanceMetadata(finance);
  return record;
}

export function isRecurringReviewDecision(
  decision: string,
): decision is RecurringReviewDecision {
  return recurringReviewDecisions.some(
    recurringDecision => recurringDecision === decision,
  );
}

export async function reopenRecurringReviewDecision({
  candidateKey,
}: {
  candidateKey: string;
}): Promise<void> {
  assertCandidateKey(candidateKey);
  await prefs.saveFinanceMetadata(
    withoutFinanceReviewDecision(
      prefs.getFinanceMetadata(),
      'recurring',
      candidateKey,
    ),
  );
}

export async function applyRecurringPaymentCandidate({
  candidateKey,
  evidenceFingerprint,
}: {
  candidateKey: string;
  evidenceFingerprint: string;
}): Promise<ApplyRecurringPaymentResult> {
  assertCandidateKey(candidateKey);
  if (
    evidenceFingerprint.length === 0 ||
    evidenceFingerprint.length > maximumEvidenceFingerprintLength
  ) {
    throw new Error('Invalid recurring evidence fingerprint.');
  }

  const currentCandidates = await readRecurringPaymentCandidates();
  const validation = validateRecurringPaymentCandidateForApply(
    candidateKey,
    evidenceFingerprint,
    currentCandidates,
  );
  if (validation.status !== 'ready') return validation;

  const candidate = validation.candidate;
  const conditions = createScheduleConditions(candidate);
  const currentScheduleId = candidate.relatedScheduleIds[0];
  let result: ApplyRecurringPaymentResult;
  if (currentScheduleId == null) {
    const scheduleId = await createSchedule({
      conditions,
      schedule: { posts_transaction: false },
    });
    result = { scheduleId, status: 'created' };
  } else {
    await updateSchedule({
      conditions,
      resetNextDate: true,
      schedule: { id: currentScheduleId },
    });
    result = { scheduleId: currentScheduleId, status: 'updated' };
  }

  await saveRecurringReviewDecision({ candidateKey, decision: 'applied' });
  return result;
}

async function readRecurringPaymentCandidates() {
  const [transactionResult, scheduleResult, payeeResult] = await Promise.all([
    aqlQuery(q('transactions').select('*')),
    aqlQuery(q('schedules').select('*')),
    aqlQuery(q('payees').select('*')),
  ]);
  const transactions = transactionResult.data as TransactionEntity[];
  const schedules = scheduleResult.data as ScheduleEntity[];
  const payees = payeeResult.data as PayeeEntity[];
  const payeeNames = new Map(payees.map(payee => [payee.id, payee.name]));

  return detectRecurringPayments(
    transactions.map(
      transaction =>
        ({
          accountId: transaction.account,
          amount: transaction.amount,
          date: transaction.date,
          id: transaction.id,
          isReconciled: transaction.reconciled === true,
          isSplitParent: transaction.is_parent === true,
          isStartingBalance: transaction.starting_balance_flag === true,
          isTombstone:
            transaction.tombstone === true || transaction._deleted === true,
          isTransfer: transaction.transfer_id != null,
          payeeId: transaction.payee ?? null,
          payeeName:
            transaction.payee == null
              ? null
              : (payeeNames.get(transaction.payee) ?? null),
        }) satisfies RecurringPaymentTransaction,
    ),
    schedules.map(projectRecurringPaymentSchedule),
  );
}

function projectRecurringPaymentSchedule(
  schedule: ScheduleEntity,
): RecurringPaymentSchedule {
  return {
    accountId: schedule._account ?? null,
    amount: schedule._amount ?? null,
    amountOperator: schedule._amountOp ?? null,
    id: schedule.id,
    isCompleted: schedule.completed,
    payeeId: schedule._payee ?? null,
    recurrence: schedule._date ?? null,
  };
}

function createScheduleConditions(candidate: {
  accountId: string;
  cadence: RecurringPaymentCadence;
  lastDate: string;
  medianAmount: number;
  payeeId: string;
}): RuleConditionEntity[] {
  if (candidate.cadence === 'ambiguous') {
    throw new Error('An ambiguous cadence cannot create a schedule.');
  }
  const frequency =
    candidate.cadence === 'annual'
      ? 'yearly'
      : candidate.cadence === 'quarterly'
        ? 'monthly'
        : candidate.cadence;
  const recurrence = {
    endDate: candidate.lastDate,
    endMode: 'never',
    endOccurrences: 1,
    frequency,
    interval: candidate.cadence === 'quarterly' ? 3 : 1,
    patterns: [],
    skipWeekend: false,
    start: candidate.lastDate,
    weekendSolveMode: 'after',
  } satisfies RecurConfig;

  return [
    { field: 'payee', op: 'is', value: candidate.payeeId },
    { field: 'account', op: 'is', value: candidate.accountId },
    { field: 'date', op: 'isapprox', value: recurrence },
    { field: 'amount', op: 'isapprox', value: -candidate.medianAmount },
  ];
}

function assertCandidateKey(candidateKey: string): void {
  if (
    candidateKey.length === 0 ||
    candidateKey.length > maximumCandidateKeyLength
  ) {
    throw new Error('Invalid recurring candidate key.');
  }
}

app.method('finance/recurring/get-decisions', getRecurringReviewDecisions);
app.method(
  'finance/recurring/save-decision',
  mutator(saveRecurringReviewDecision),
);
app.method(
  'finance/recurring/reopen-decision',
  mutator(reopenRecurringReviewDecision),
);
app.method(
  'finance/recurring/apply',
  mutator(undoable(applyRecurringPaymentCandidate)),
);
app.method('finance-categorization-status', getCategorizationStatus);
app.method('finance-categorization-models', getCategorizationModels);
app.method('finance-categorize', categorizeTransactions);
app.method('finance-categorization-api-key-set', setCategorizationApiKey);
app.method(
  'finance-categorization-apply',
  mutator(undoable(applyFinanceCategorization)),
);
