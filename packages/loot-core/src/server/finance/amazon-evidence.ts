import * as db from '#server/db';
import * as prefs from '#server/prefs';
import { batchMessages } from '#server/sync';
import { getCurrency } from '#shared/currencies';
import {
  amazonEvidencePaymentMatches,
  defaultAmazonImportProfile,
  fingerprintAmazonEvidenceValue,
  maximumAmazonEvidenceBatchSize,
  resolveAmazonEvidenceMatchScope,
  suggestAmazonEvidenceMatches,
  validateAmazonEvidenceCorrection,
  validateAmazonEvidenceDraft,
  validateAmazonImportProfile,
} from '#shared/finance/amazon-evidence';
import type {
  AmazonEvidence,
  AmazonEvidenceCandidateTarget,
  AmazonEvidenceCorrection,
  AmazonEvidenceDraft,
  AmazonEvidenceEntry,
  AmazonEvidenceLink,
  AmazonEvidenceMatch,
  AmazonEvidenceMatchScope,
} from '#shared/finance/amazon-evidence';

type BudgetRequest = { expectedBudgetId: string };
type SourceRequest = BudgetRequest & {
  id: string;
  expectedSourceFingerprint: string;
};
type EvidenceGuard = Omit<SourceRequest, 'expectedBudgetId'> & {
  expectedLinkFingerprint: string | null;
};
type ImportRequest = BudgetRequest & {
  importProfile?: string;
  drafts: readonly AmazonEvidenceDraft[];
  replace?: readonly (EvidenceGuard & {
    expectedIncomingFingerprint: string;
  })[];
};
type LinkRequest = BudgetRequest &
  EvidenceGuard & {
    transactionId: string;
    expectedTargetFingerprint: string;
    acknowledgeMissingAmount?: boolean;
    productIds?: readonly string[];
    correction?: AmazonEvidenceCorrection;
  };
type ImportEntry =
  | { status: 'saved' | 'duplicate'; evidence: AmazonEvidence }
  | {
      status: 'conflict';
      evidence: AmazonEvidence;
      incomingFingerprint: string;
    };
type Stale = { status: 'stale' };
const stale: Stale = { status: 'stale' };

type StoredEvidence = {
  draft: AmazonEvidenceDraft;
  importProfile: string;
  revision: number;
  fingerprint: string;
};
type StoredLink = Omit<
  AmazonEvidenceLink,
  'id' | 'evidenceId' | 'transactionId'
>;
type MatchTarget = AmazonEvidenceCandidateTarget & {
  importedPayee: string | null;
};

function budgetMatches(budget: BudgetRequest): boolean {
  return (
    Boolean(budget.expectedBudgetId) &&
    budget.expectedBudgetId === prefs.getPrefs()?.id
  );
}

function toEvidence(row: db.DbAmazonEvidence): AmazonEvidence | null {
  if (row.tombstone || !row.payload) return null;
  const stored: StoredEvidence = JSON.parse(row.payload);
  return {
    ...stored.draft,
    id: row.id,
    importProfile: stored.importProfile,
    revision: stored.revision,
    fingerprint: stored.fingerprint,
    tombstone: false,
  };
}

function toLink(row: db.DbAmazonEvidenceLink): AmazonEvidenceLink {
  const stored: StoredLink = JSON.parse(row.payload);
  return {
    ...stored,
    id: row.id,
    evidenceId: row.evidence_id,
    transactionId: row.transaction_id,
  };
}

async function storedEvidence(id: string): Promise<AmazonEvidence | null> {
  const row = await db.getAmazonEvidence(id);
  return row ? toEvidence(row) : null;
}

function linkFingerprint(
  links: readonly AmazonEvidenceLink[],
): Promise<string> | null {
  return links.length ? fingerprintAmazonEvidenceValue(links) : null;
}

async function activeLinks(evidenceId: string) {
  return (await db.getActiveAmazonEvidenceLinks(evidenceId)).map(toLink);
}

async function guardedEvidence(request: BudgetRequest & EvidenceGuard) {
  if (!budgetMatches(request)) return null;
  const evidence = await storedEvidence(request.id);
  if (!evidence || evidence.fingerprint !== request.expectedSourceFingerprint) {
    return null;
  }
  const links = await activeLinks(evidence.id);
  if ((await linkFingerprint(links)) !== request.expectedLinkFingerprint) {
    return null;
  }
  return { evidence, links };
}

export async function importAmazonEvidence(
  request: ImportRequest,
): Promise<{ status: 'ok'; results: ImportEntry[] } | Stale> {
  if (!budgetMatches(request)) return stale;
  const { drafts, replace = [] } = request;
  if (
    !Array.isArray(drafts) ||
    drafts.length > maximumAmazonEvidenceBatchSize ||
    !Array.isArray(replace) ||
    replace.length > drafts.length
  ) {
    throw new Error('Invalid Amazon evidence import batch.');
  }
  const importProfile = validateAmazonImportProfile(
    request.importProfile ?? defaultAmazonImportProfile,
  );
  const normalized = await Promise.all(
    drafts.map(async (input: unknown) => {
      const draft = validateAmazonEvidenceDraft(input);
      const id = await fingerprintAmazonEvidenceValue([
        importProfile,
        draft.sourceKind,
        draft.sourceKey,
      ]);
      const fingerprint = await fingerprintAmazonEvidenceValue([
        importProfile,
        draft,
      ]);
      return { draft, id, fingerprint };
    }),
  );
  const replacements = new Map(
    replace.map(replacement => [replacement.id, replacement]),
  );
  if (replacements.size !== replace.length) return stale;
  const results: ImportEntry[] = [];
  const observed = new Map<string, AmazonEvidence>();
  const writes = new Map<string, db.DbAmazonEvidence>();
  for (const { draft, id, fingerprint } of normalized) {
    const current = observed.get(id) ?? (await storedEvidence(id));
    const replacement = replacements.get(id);
    if (replacement) {
      if (
        !current ||
        current.fingerprint === fingerprint ||
        current.fingerprint !== replacement.expectedSourceFingerprint ||
        fingerprint !== replacement.expectedIncomingFingerprint ||
        (await linkFingerprint(await activeLinks(id))) !==
          replacement.expectedLinkFingerprint
      ) {
        return stale;
      }
      replacements.delete(id);
    }
    if (current && !replacement) {
      results.push(
        current.fingerprint === fingerprint
          ? { status: 'duplicate', evidence: current }
          : {
              status: 'conflict',
              evidence: current,
              incomingFingerprint: fingerprint,
            },
      );
      observed.set(id, current);
      continue;
    }
    const revision = (current?.revision ?? 0) + 1;
    const payload: StoredEvidence = {
      draft,
      importProfile,
      revision,
      fingerprint,
    };
    const evidence: AmazonEvidence = {
      ...draft,
      id,
      importProfile,
      fingerprint,
      revision,
      tombstone: false,
    };
    writes.set(id, {
      id,
      source_key: draft.sourceKey,
      payload: JSON.stringify(payload),
      tombstone: 0,
    });
    observed.set(id, evidence);
    results.push({ status: 'saved', evidence });
  }
  if (replacements.size > 0 || !budgetMatches(request)) return stale;
  await batchMessages(async () => {
    for (const row of writes.values()) await db.upsertAmazonEvidence(row);
  });
  return { status: 'ok', results };
}

async function budgetCurrency(): Promise<string> {
  const preferences = await db.all<Pick<db.DbPreference, 'id' | 'value'>>(
    "SELECT id, value FROM preferences WHERE id IN ('flags.currency', 'defaultCurrencyCode')",
  );
  const values = new Map(preferences.map(({ id, value }) => [id, value]));
  const configured =
    values.get('flags.currency') === 'true'
      ? values.get('defaultCurrencyCode')
      : null;
  return getCurrency(configured ?? 'USD').code || 'USD';
}

async function toTarget(
  row: db.DbAmazonEvidenceTarget,
  currency: string,
): Promise<MatchTarget> {
  const date = db.fromDateRepr(row.date);
  const fingerprint = await fingerprintAmazonEvidenceValue([
    row.id,
    row.account_id,
    currency,
    date,
    row.amount,
    row.payee_id,
    row.payee,
    row.imported_payee,
  ]);
  return {
    transactionId: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    date,
    amount: row.amount,
    currency,
    payee: row.payee ?? row.imported_payee,
    fingerprint,
    importedPayee: row.imported_payee,
  };
}

export async function readAmazonEvidenceEntries(): Promise<
  AmazonEvidenceEntry[]
> {
  const [rows, linkRows, currency] = await Promise.all([
    db.getActiveAmazonEvidence(),
    db.getActiveAmazonEvidenceLinks(),
    budgetCurrency(),
  ]);
  const linksByEvidence = new Map<string, AmazonEvidenceLink[]>();
  for (const row of linkRows) {
    const links = linksByEvidence.get(row.evidence_id) ?? [];
    links.push(toLink(row));
    linksByEvidence.set(row.evidence_id, links);
  }
  const targetRows = await db.getAmazonEvidenceTargetsById([
    ...new Set(linkRows.map(link => link.transaction_id)),
  ]);
  const targets = new Map(
    await Promise.all(
      targetRows.map(
        async row => [row.id, await toTarget(row, currency)] as const,
      ),
    ),
  );
  const entries: AmazonEvidenceEntry[] = [];
  for (const row of rows) {
    const evidence = toEvidence(row);
    if (!evidence) continue;
    const confirmations = linksByEvidence.get(evidence.id) ?? [];
    const [link] = confirmations;
    const target = link ? targets.get(link.transactionId) : undefined;
    const status = !link
      ? 'unlinked'
      : confirmations.length > 1
        ? 'conflict'
        : !target ||
            link.sourceFingerprint !== evidence.fingerprint ||
            link.sourceRevision !== evidence.revision ||
            target.fingerprint !== link.targetFingerprint ||
            !amazonEvidencePaymentMatches(evidence, target, link.correction)
          ? 'needs-review'
          : 'confirmed';
    entries.push({
      evidence,
      link: {
        status,
        confirmations,
        fingerprint: await linkFingerprint(confirmations),
        targets: confirmations.flatMap(confirmation => {
          const match = targets.get(confirmation.transactionId);
          if (!match) return [];
          const { importedPayee: _importedPayee, ...target } = match;
          return [target];
        }),
      },
    });
  }
  return entries;
}

export async function listAmazonEvidence(
  request: BudgetRequest,
): Promise<{ status: 'ok'; entries: AmazonEvidenceEntry[] } | Stale> {
  if (!budgetMatches(request)) return stale;
  const entries = await readAmazonEvidenceEntries();
  return budgetMatches(request) ? { status: 'ok', entries } : stale;
}

export async function matchAmazonEvidence(
  request: SourceRequest & { scope?: AmazonEvidenceMatchScope },
): Promise<{ status: 'ok'; candidates: AmazonEvidenceMatch[] } | Stale> {
  if (!budgetMatches(request)) return stale;
  const evidence = await storedEvidence(request.id);
  if (!evidence || evidence.fingerprint !== request.expectedSourceFingerprint) {
    return stale;
  }
  const scope = resolveAmazonEvidenceMatchScope(
    evidence,
    request.scope,
    new Date().toISOString().slice(0, 10),
  );
  const [rows, currency] = await Promise.all([
    db.getAmazonEvidenceTargetsByDate(scope.startDate, scope.endDate),
    budgetCurrency(),
  ]);
  const targets = await Promise.all(rows.map(row => toTarget(row, currency)));
  if (!budgetMatches(request)) return stale;
  return {
    status: 'ok',
    candidates: suggestAmazonEvidenceMatches(evidence, targets, scope).slice(
      0,
      200,
    ),
  };
}

export async function linkAmazonEvidence(
  request: LinkRequest,
): Promise<{ status: 'linked' | 'ineligible' } | Stale> {
  const current = await guardedEvidence(request);
  if (!current) return stale;
  const { evidence, links } = current;
  const [rows, currency] = await Promise.all([
    db.getAmazonEvidenceTargetsById([request.transactionId]),
    budgetCurrency(),
  ]);
  const [row] = rows;
  if (!row) return { status: 'ineligible' };
  const target = await toTarget(row, currency);
  const correction =
    request.correction === undefined
      ? null
      : validateAmazonEvidenceCorrection(request.correction);
  const acknowledgedMissingAmount = request.acknowledgeMissingAmount === true;
  if (
    !amazonEvidencePaymentMatches(evidence, target, correction) ||
    (evidence.chargeAmount === null &&
      !correction &&
      !acknowledgedMissingAmount)
  ) {
    return { status: 'ineligible' };
  }
  if (target.fingerprint !== request.expectedTargetFingerprint) return stale;
  const included = request.productIds;
  if (
    included !== undefined &&
    (!Array.isArray(included) ||
      included.length === 0 ||
      included.length > evidence.products.length ||
      new Set(included).size !== included.length ||
      !included.every(id =>
        evidence.products.some(product => product.id === id),
      ))
  ) {
    return { status: 'ineligible' };
  }
  const payload: StoredLink = {
    sourceRevision: evidence.revision,
    sourceFingerprint: evidence.fingerprint,
    targetFingerprint: target.fingerprint,
    productIds: included ? [...included].sort() : null,
    acknowledgedMissingAmount,
    correction,
  };
  const id = await fingerprintAmazonEvidenceValue([
    evidence.id,
    links.map(link => link.id),
    target.transactionId,
    payload,
  ]);
  if (!budgetMatches(request)) return stale;
  await batchMessages(async () => {
    for (const link of links) await db.deleteAmazonEvidenceLink(link.id);
    await db.upsertAmazonEvidenceLink({
      id,
      evidence_id: evidence.id,
      transaction_id: target.transactionId,
      payload: JSON.stringify(payload),
      tombstone: 0,
    });
  });
  return { status: 'linked' };
}

export async function unlinkAmazonEvidence(
  request: BudgetRequest & EvidenceGuard,
): Promise<{ status: 'unlinked' } | Stale> {
  const current = await guardedEvidence(request);
  if (!current || !budgetMatches(request)) return stale;
  await batchMessages(async () => {
    for (const link of current.links) {
      await db.deleteAmazonEvidenceLink(link.id);
    }
  });
  return { status: 'unlinked' };
}

export async function deleteAmazonEvidence(
  request: BudgetRequest & EvidenceGuard,
): Promise<{ status: 'deleted' } | Stale> {
  const current = await guardedEvidence(request);
  if (!current || !budgetMatches(request)) return stale;
  await batchMessages(async () => {
    for (const link of current.links) {
      await db.deleteAmazonEvidenceLink(link.id);
    }
    await db.deleteAmazonEvidence(current.evidence.id);
  });
  return { status: 'deleted' };
}
