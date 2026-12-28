import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Input } from '@actual-app/components/input';
import { Select } from '@actual-app/components/select';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';
import {
  getDefaultSelectedCategorizationCandidateIds,
  maximumCategorizationCandidates,
  requestCategorizationProposalsSequentially,
  toCategorizationGatewayCandidate,
  withCategorizationReceiptEvidence,
} from '@actual-app/core/shared/finance-categorization';
import type {
  CategorizationIneligibilityReason,
  CategorizationProposal,
  PreparedCategorizationCandidate,
} from '@actual-app/core/shared/finance-categorization';
import type { Query, QueryState } from '@actual-app/core/shared/query';
import { defaultFinanceCategorizationSettings } from '@actual-app/core/types/finance';
import type { FinanceCategorizationSettings } from '@actual-app/core/types/finance';
import type { Receipt } from '@actual-app/core/types/receipts';
import { v4 as uuidv4 } from 'uuid';

import { Information } from '#components/alerts';
import {
  Modal,
  ModalButtons,
  ModalCloseButton,
  ModalHeader,
} from '#components/common/Modal';
import { FinancialText } from '#components/FinancialText';
import { FormField, FormLabel } from '#components/forms';
import { LabeledCheckbox } from '#components/forms/LabeledCheckbox';
import {
  normalizeCategorizationCurrencyCode,
  prepareCategorizationScopeCandidates,
} from '#components/transactions/categorization';
import type {
  CategorizationQueryRow,
  CategorizationScope,
} from '#components/transactions/categorization';
import { useCategories } from '#hooks/useCategories';
import { useFormat } from '#hooks/useFormat';
import { useSyncedPref } from '#hooks/useSyncedPref';
import { useUndo } from '#hooks/useUndo';
import type { Modal as ModalType } from '#modals/modalsSlice';
import { aqlQuery } from '#queries/aqlQuery';
type AutoCategorizeModalProps = Extract<
  ModalType,
  { name: 'auto-categorize' }
>['options'];

type ModalStage =
  | 'applied'
  | 'applying'
  | 'consent'
  | 'preparing'
  | 'requesting'
  | 'review'
  | 'setup';

type ReviewRow = {
  candidate: PreparedCategorizationCandidate;
  proposal: CategorizationProposal;
};

const categorizationReviewPageSize = 10;

function parseCategorizationSettings(
  serializedSettings: string | undefined,
): FinanceCategorizationSettings {
  if (!serializedSettings) return defaultFinanceCategorizationSettings;
  try {
    const value: unknown = JSON.parse(serializedSettings);
    if (!value || typeof value !== 'object') {
      return defaultFinanceCategorizationSettings;
    }
    const settings = value as Partial<FinanceCategorizationSettings>;
    const parsedCategoryIds: unknown[] = Array.isArray(settings.categoryIds)
      ? settings.categoryIds
      : [];
    return {
      categoryGuidance:
        settings.categoryGuidance &&
        typeof settings.categoryGuidance === 'object' &&
        !Array.isArray(settings.categoryGuidance)
          ? settings.categoryGuidance
          : {},
      categoryIds: [
        ...new Set(
          parsedCategoryIds.filter(
            (categoryId): categoryId is string =>
              typeof categoryId === 'string',
          ),
        ),
      ],
      masterPrompt:
        typeof settings.masterPrompt === 'string' &&
        settings.masterPrompt.trim().length > 0
          ? settings.masterPrompt
          : defaultFinanceCategorizationSettings.masterPrompt,
      model:
        typeof settings.model === 'string' && settings.model.trim()
          ? settings.model.trim()
          : defaultFinanceCategorizationSettings.model,
    };
  } catch {
    return defaultFinanceCategorizationSettings;
  }
}

function countSkippedTransactions(
  skipped: Record<CategorizationIneligibilityReason, number>,
) {
  return Object.values(skipped).reduce((total, count) => total + count, 0);
}

export function AutoCategorizeModal({
  currentQuery,
  initialScope,
  selectedTransactionIds,
  onApplied,
  onCreateRule,
}: AutoCategorizeModalProps) {
  const { t } = useTranslation();
  const format = useFormat();
  const { undo, showUndoNotification } = useUndo();
  const { data: categoryData } = useCategories();
  const [serializedSettings] = useSyncedPref('finance.openai-categorization');
  const settings = useMemo(
    () => parseCategorizationSettings(serializedSettings),
    [serializedSettings],
  );
  const categoriesById = useMemo(
    () =>
      new Map(
        (categoryData?.list ?? []).map(category => [category.id, category]),
      ),
    [categoryData?.list],
  );
  const selectableCategoryIds = useMemo(
    () =>
      new Set(
        (categoryData?.grouped ?? [])
          .filter(group => !group.hidden)
          .flatMap(group => group.categories ?? [])
          .filter(category => !category.hidden)
          .map(category => category.id),
      ),
    [categoryData?.grouped],
  );
  const allowedCategories = useMemo(
    () =>
      settings.categoryIds.flatMap(categoryId => {
        const category = categoriesById.get(categoryId);
        return category &&
          selectableCategoryIds.has(category.id) &&
          !category.hidden
          ? [category]
          : [];
      }),
    [categoriesById, selectableCategoryIds, settings.categoryIds],
  );
  const allowedCategoryIds = useMemo(
    () => new Set(allowedCategories.map(category => category.id)),
    [allowedCategories],
  );

  const [stage, setStage] = useState<ModalStage>('setup');
  const [scopeKind, setScopeKind] =
    useState<CategorizationScope['kind']>(initialScope);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [includeCategorized, setIncludeCategorized] = useState(false);
  const [includeReconciled, setIncludeReconciled] = useState(false);
  const [preparedEligibility, setPreparedEligibility] = useState({
    includeCategorized: false,
    includeReconciled: false,
  });
  const [acceptedDisclosure, setAcceptedDisclosure] = useState(false);
  const [preparedCandidates, setPreparedCandidates] = useState<
    PreparedCategorizationCandidate[]
  >([]);
  const [skippedCounts, setSkippedCounts] = useState<Record<
    CategorizationIneligibilityReason,
    number
  > | null>(null);
  const [reviewRows, setReviewRows] = useState<ReviewRow[]>([]);
  const [reviewPage, setReviewPage] = useState(0);
  const [
    showOnlyWithoutSuggestedCategory,
    setShowOnlyWithoutSuggestedCategory,
  ] = useState(false);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Set<string>>(
    new Set(),
  );
  const [appliedTransactionIds, setAppliedTransactionIds] = useState<string[]>(
    [],
  );
  const [applySkippedCount, setApplySkippedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const isPreparingScope = useRef(false);
  const requestAbortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestAbortControllerRef.current?.abort();
    };
  }, []);

  const scopeOptions: Array<readonly [CategorizationScope['kind'], string]> = [
    ...(selectedTransactionIds.length > 0
      ? ([['selected', t('Selected transactions')]] as const)
      : []),
    ['current-filter', t('Current filtered view')],
    ['date-range', t('Inclusive date range')],
    ['all', t('All eligible transactions')],
  ];

  const buildScope = (): CategorizationScope => {
    switch (scopeKind) {
      case 'selected':
        return { kind: 'selected', transactionIds: selectedTransactionIds };
      case 'current-filter':
        return {
          kind: 'current-filter',
          query: JSON.parse(currentQuery) as QueryState,
        };
      case 'date-range':
        return { kind: 'date-range', startDate, endDate };
      case 'all':
        return { kind: 'all' };
      default:
        throw new Error('Unsupported categorization scope');
    }
  };

  const readCategorizationPage = async (query: Query) => {
    if (!isMountedRef.current) return [];
    const { data } = await aqlQuery(query);
    return data as CategorizationQueryRow[];
  };

  const prepareScope = async () => {
    if (isPreparingScope.current) return;
    setError(null);
    if (allowedCategories.length === 0) {
      setError(
        t('Choose at least one category in OpenAI categorization settings.'),
      );
      return;
    }
    if (
      scopeKind === 'date-range' &&
      (!startDate || !endDate || startDate > endDate)
    ) {
      setError(t('Choose a valid inclusive date range.'));
      return;
    }

    const eligibility = { includeCategorized, includeReconciled };
    isPreparingScope.current = true;
    setStage('preparing');
    try {
      const resolved = await prepareCategorizationScopeCandidates({
        scope: buildScope(),
        ...eligibility,
        currency: normalizeCategorizationCurrencyCode(format.currency.code),
        decimalPlaces: format.currency.decimalPlaces,
        createCandidateId: uuidv4,
        readPage: readCategorizationPage,
      });
      if (!isMountedRef.current) return;
      if (resolved.exceededMaximum) {
        setError(
          t(
            'This scope contains more than {{maximum}} eligible transactions. Choose a smaller scope.',
            { maximum: maximumCategorizationCandidates },
          ),
        );
        return;
      }
      if (resolved.candidates.length === 0) {
        setError(t('This scope contains no eligible transactions.'));
        return;
      }
      setPreparedCandidates(resolved.candidates);
      setPreparedEligibility(eligibility);
      setSkippedCounts(resolved.skipped);
      setAcceptedDisclosure(false);
      setStage('consent');
    } catch {
      if (isMountedRef.current) {
        setError(t('Actual could not read the transactions in this scope.'));
      }
    } finally {
      isPreparingScope.current = false;
      if (isMountedRef.current) {
        setStage(current => (current === 'preparing' ? 'setup' : current));
      }
    }
  };

  const requestProposals = async () => {
    if (!acceptedDisclosure) return;
    const controller = new AbortController();
    requestAbortControllerRef.current?.abort();
    requestAbortControllerRef.current = controller;
    setError(null);
    setAcceptedDisclosure(false);
    setStage('requesting');
    try {
      let changedBatchCount = 0;
      const receiptList = await send('receipts/list');
      const receipts = Array.isArray(receiptList) ? receiptList : [];
      const receiptsByTransactionId = new Map<string, Receipt>();
      for (const receipt of receipts) {
        if (receipt.transactionId && !receipt.linkConflict) {
          receiptsByTransactionId.set(receipt.transactionId, receipt);
        }
      }
      const candidatesWithReceiptEvidence = preparedCandidates.map(candidate =>
        withCategorizationReceiptEvidence(
          candidate,
          receiptsByTransactionId.get(candidate.transactionId),
        ),
      );
      const result = await requestCategorizationProposalsSequentially({
        candidates: candidatesWithReceiptEvidence,
        allowedCategoryIds,
        signal: controller.signal,
        requestBatch: async batch => {
          const current = await prepareCategorizationScopeCandidates({
            scope: {
              kind: 'selected',
              transactionIds: batch.map(candidate => candidate.transactionId),
            },
            ...preparedEligibility,
            currency: normalizeCategorizationCurrencyCode(format.currency.code),
            decimalPlaces: format.currency.decimalPlaces,
            createCandidateId: uuidv4,
            readPage: readCategorizationPage,
          });
          if (controller.signal.aborted || !isMountedRef.current) {
            return { error: 'aborted' };
          }
          const currentByTransactionId = new Map(
            current.candidates.map(candidate => [
              candidate.transactionId,
              candidate,
            ]),
          );
          if (
            batch.some(
              candidate =>
                currentByTransactionId.get(candidate.transactionId)
                  ?.transactionFingerprint !== candidate.transactionFingerprint,
            )
          ) {
            changedBatchCount++;
            return { error: 'transactions-changed' };
          }
          const result = await send('finance-categorize', {
            model: settings.model,
            categorization_instruction: settings.masterPrompt,
            categories: allowedCategories.map(category => ({
              category_id: category.id,
              name: category.name,
              guidance: settings.categoryGuidance[category.id] || undefined,
            })),
            candidates: batch.map(toCategorizationGatewayCandidate),
          });
          if ('error' in result) {
            return result;
          }
          return result.proposals.map(proposal => ({
            candidateId: proposal.candidate_id,
            categoryId: proposal.category_id,
            confidence: proposal.confidence,
            explanation: proposal.explanation,
          }));
        },
      });
      if (
        !isMountedRef.current ||
        requestAbortControllerRef.current !== controller
      ) {
        return;
      }
      const candidatesById = new Map(
        candidatesWithReceiptEvidence.map(candidate => [
          candidate.candidateId,
          candidate,
        ]),
      );
      const nextReviewRows = result.proposals.map(proposal => ({
        candidate: candidatesById.get(proposal.candidateId)!,
        proposal,
      }));
      const failed = result.failedCandidateCount;
      const unattempted =
        preparedCandidates.length - result.proposals.length - failed;
      if (result.outcome === 'aborted') {
        setError(
          t(
            'Stopped. {{failed}} transactions failed and {{unattempted}} were not attempted. No transactions were changed.',
            { failed, unattempted },
          ),
        );
      } else if (result.outcome === 'setup-failed') {
        const setupMessage =
          result.setupFailure === 'not-configured'
            ? t('Set up an OpenAI API key before trying again.')
            : result.setupFailure === 'provider-authentication-failed'
              ? t('OpenAI denied access. Check your API key and model access.')
              : result.setupFailure === 'incompatible-model'
                ? t(
                    'The selected OpenAI model is not supported for categorization.',
                  )
                : t(
                    'Reconnect Actual to the budget server and check budget access.',
                  );
        setError(
          `${setupMessage} ${t(
            '{{failed}} transactions failed and {{unattempted}} were not attempted. No transactions were changed.',
            { failed, unattempted },
          )}`,
        );
      } else if (result.outcome === 'failed') {
        setError(
          changedBatchCount > 0
            ? t(
                'Some transactions changed since review. Review the scope again before sending them. {{count}} transactions were not analyzed.',
                { count: failed },
              )
            : nextReviewRows.length > 0
              ? t(
                  '{{count}} transactions failed. Review the suggestions from successful batches. No transactions were changed.',
                  { count: failed },
                )
              : t(
                  'No suggestions could be generated. {{count}} transactions failed. No transactions were changed.',
                  { count: failed },
                ),
        );
      }
      if (nextReviewRows.length === 0) {
        setStage(changedBatchCount > 0 ? 'setup' : 'consent');
        return;
      }
      setReviewRows(nextReviewRows);
      setReviewPage(0);
      setSelectedCandidateIds(
        getDefaultSelectedCategorizationCandidateIds(result.proposals),
      );
      setStage('review');
    } catch {
      if (!isMountedRef.current) return;
      setError(
        t(
          'Actual could not prepare suggestions. No transactions were changed.',
        ),
      );
      setStage('consent');
    } finally {
      if (requestAbortControllerRef.current === controller) {
        requestAbortControllerRef.current = null;
      }
    }
  };

  const stopRequestingProposals = () => {
    requestAbortControllerRef.current?.abort();
  };

  const applySelectedProposals = async () => {
    const selectedRows = reviewRows.filter(
      row =>
        selectedCandidateIds.has(row.candidate.candidateId) &&
        row.proposal.categoryId !== null,
    );
    if (selectedRows.length === 0) return;
    setError(null);
    setStage('applying');
    try {
      const result = await send('finance-categorization-apply', {
        ...preparedEligibility,
        proposals: selectedRows.map(row => ({
          categoryId: row.proposal.categoryId!,
          fingerprint: row.candidate.fingerprint,
          transactionId: row.candidate.transactionId,
        })),
      });
      setAppliedTransactionIds(result.appliedTransactionIds);
      setApplySkippedCount(result.skipped.length);
      await onApplied();
      showUndoNotification({
        message: t('{{count}} transactions categorized', {
          count: result.appliedTransactionIds.length,
        }),
      });
      setStage('applied');
    } catch {
      setError(
        t(
          'Actual could not apply these suggestions. No unsafe rows were changed.',
        ),
      );
      setStage('review');
    }
  };

  const selectedProposalCount = selectedCandidateIds.size;
  const selectableCandidateIds = reviewRows.flatMap(row =>
    row.proposal.categoryId ? [row.candidate.candidateId] : [],
  );
  const skippedTransactionCount = skippedCounts
    ? countSkippedTransactions(skippedCounts)
    : 0;
  const requestedTransactionCount =
    scopeKind === 'selected'
      ? selectedTransactionIds.length
      : preparedCandidates.length + skippedTransactionCount;
  const skippedReasonSummary = skippedCounts
    ? (
        [
          [t('already categorized'), skippedCounts['already-categorized']],
          [t('deleted'), skippedCounts.deleted],
          [
            t('missing description or payee'),
            skippedCounts['missing-description'],
          ],
          [t('off-budget account'), skippedCounts['off-budget']],
          [t('reconciled'), skippedCounts.reconciled],
          [t('split transaction'), skippedCounts.split],
          [t('starting balance'), skippedCounts['starting-balance']],
          [t('transfer'), skippedCounts.transfer],
          [t('zero amount'), skippedCounts['zero-amount']],
        ] satisfies Array<readonly [string, number]>
      )
        .filter(([, count]) => count > 0)
        .map(([label, count]) => `${label}: ${count}`)
        .join('; ')
    : '';
  const categoryOptions: Array<readonly [string, string]> = [
    ['', t('No category')],
    ...allowedCategories.map(category => [category.id, category.name] as const),
  ];
  const filteredReviewRows = showOnlyWithoutSuggestedCategory
    ? reviewRows.filter(row => row.proposal.categoryId === null)
    : reviewRows;
  const reviewPageCount = Math.ceil(
    filteredReviewRows.length / categorizationReviewPageSize,
  );
  const currentReviewPage = Math.min(
    reviewPage,
    Math.max(0, reviewPageCount - 1),
  );
  const visibleReviewRows = filteredReviewRows.slice(
    currentReviewPage * categorizationReviewPageSize,
    (currentReviewPage + 1) * categorizationReviewPageSize,
  );

  return (
    <Modal
      name="auto-categorize"
      containerProps={{ style: { width: 900, maxWidth: '95vw' } }}
      onClose={stopRequestingProposals}
    >
      {({ state }) => (
        <>
          <ModalHeader
            title={t('Auto-categorize transactions')}
            rightContent={<ModalCloseButton onPress={() => state.close()} />}
          />
          <View style={{ gap: 16, maxHeight: '80vh' }}>
            {stage === 'setup' && (
              <>
                <FormField>
                  <FormLabel
                    title={t('Transactions to classify')}
                    htmlFor="categorization-scope"
                  />
                  <Select
                    id="categorization-scope"
                    value={scopeKind}
                    options={scopeOptions}
                    onChange={setScopeKind}
                    style={{ width: 280 }}
                  />
                </FormField>
                {scopeKind === 'date-range' && (
                  <View style={{ flexDirection: 'row', gap: 12 }}>
                    <FormField>
                      <FormLabel
                        title={t('Start date')}
                        htmlFor="categorization-start-date"
                      />
                      <Input
                        id="categorization-start-date"
                        type="date"
                        value={startDate}
                        onChange={event =>
                          setStartDate(event.currentTarget.value)
                        }
                      />
                    </FormField>
                    <FormField>
                      <FormLabel
                        title={t('End date')}
                        htmlFor="categorization-end-date"
                      />
                      <Input
                        id="categorization-end-date"
                        type="date"
                        value={endDate}
                        onChange={event =>
                          setEndDate(event.currentTarget.value)
                        }
                      />
                    </FormField>
                  </View>
                )}
                <LabeledCheckbox
                  id="categorization-include-reconciled"
                  checked={includeReconciled}
                  onChange={event =>
                    setIncludeReconciled(event.currentTarget.checked)
                  }
                >
                  <Trans>Include reconciled transactions</Trans>
                </LabeledCheckbox>
                <LabeledCheckbox
                  id="categorization-include-categorized"
                  checked={includeCategorized}
                  onChange={event =>
                    setIncludeCategorized(event.currentTarget.checked)
                  }
                >
                  <Trans>
                    Include already categorized transactions and allow replacing
                    their categories
                  </Trans>
                </LabeledCheckbox>
                <Information>
                  <Trans count={allowedCategories.length}>
                    OpenAI may choose from {{ count: allowedCategories.length }}
                    configured categories. Change the allow-list and guidance in
                    Settings.
                  </Trans>
                </Information>
                <Information>
                  <Trans>
                    Transaction notes, including personal text and purchase
                    details, will be sent to OpenAI when you generate
                    suggestions. Notes longer than 1,000 characters are
                    truncated. Attaching an Amazon order does not itself send it
                    to OpenAI.
                  </Trans>
                </Information>
                <ModalButtons
                  style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                >
                  <Button onPress={() => state.close()}>
                    <Trans>Cancel</Trans>
                  </Button>
                  <Button variant="primary" onPress={() => void prepareScope()}>
                    <Trans>Review eligible transactions</Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {stage === 'preparing' && (
              <>
                <View role="status">
                  <Information>
                    <Trans>Finding eligible transactions…</Trans>
                  </Information>
                </View>
                <ModalButtons>
                  <Button onPress={() => state.close()}>
                    <Trans>Cancel</Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {stage === 'consent' && (
              <>
                {scopeKind === 'selected' ? (
                  <Text>
                    <Trans>
                      Requested selected transactions:{' '}
                      {{ requested: requestedTransactionCount }}. Eligible
                      transactions: {{ eligible: preparedCandidates.length }}.
                      Sequential OpenAI requests:{' '}
                      {{ requests: Math.ceil(preparedCandidates.length / 25) }}.
                      Skipped ineligible selected rows:{' '}
                      {{ skipped: skippedTransactionCount }}.
                    </Trans>
                  </Text>
                ) : (
                  <Text>
                    <Trans>
                      Requested transactions:{' '}
                      {{ requested: requestedTransactionCount }}. Eligible
                      transactions: {{ eligible: preparedCandidates.length }}.
                      Sequential OpenAI requests:{' '}
                      {{ requests: Math.ceil(preparedCandidates.length / 25) }}.
                      Skipped ineligible rows:{' '}
                      {{ skipped: skippedTransactionCount }}.
                    </Trans>
                  </Text>
                )}
                {skippedReasonSummary && (
                  <Text style={{ color: theme.pageTextSubdued }}>
                    {t('Skipped reasons: {{reasons}}', {
                      reasons: skippedReasonSummary,
                    })}
                  </Text>
                )}
                <Information>
                  {scopeKind === 'selected' ? (
                    <Trans>
                      Descriptions, payees, dates, amounts, currency, account
                      names, your selected category names and guidance, and your
                      custom instruction and up to the first 1,000 characters of
                      each transaction note will be sent to OpenAI to generate
                      suggestions. For linked reviewed receipts, the merchant
                      and up to 4,000 characters of the reviewed OCR transcript
                      may also be sent, up to 8 KiB of receipt evidence per
                      transaction. Notes may include personal text, order IDs,
                      payment details, or other sensitive information. Receipt
                      images and unchecked transactions are not sent.
                    </Trans>
                  ) : (
                    <Trans>
                      Descriptions, payees, dates, amounts, currency, account
                      names, your selected category names and guidance, and your
                      custom instruction and up to the first 1,000 characters of
                      each transaction note will be sent to OpenAI to generate
                      suggestions. For linked reviewed receipts, the merchant
                      and up to 4,000 characters of the reviewed OCR transcript
                      may also be sent, up to 8 KiB of receipt evidence per
                      transaction. Notes may include personal text, order IDs,
                      payment details, or other sensitive information. Receipt
                      images and transactions outside this chosen scope are not
                      sent.
                    </Trans>
                  )}
                </Information>
                <LabeledCheckbox
                  id="categorization-privacy-consent"
                  checked={acceptedDisclosure}
                  onChange={event =>
                    setAcceptedDisclosure(event.currentTarget.checked)
                  }
                >
                  <Trans>
                    I understand and want to generate suggestions for this run
                  </Trans>
                </LabeledCheckbox>
                <ModalButtons
                  style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                >
                  <Button onPress={() => setStage('setup')}>
                    <Trans>Back</Trans>
                  </Button>
                  <Button
                    variant="primary"
                    isDisabled={!acceptedDisclosure}
                    onPress={() => void requestProposals()}
                  >
                    <Trans>Generate suggestions</Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {stage === 'requesting' && (
              <>
                <Information>
                  <Trans>
                    Requesting categorization suggestions sequentially. Nothing
                    is being changed yet.
                  </Trans>
                </Information>
                <ModalButtons
                  style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                >
                  <Button onPress={stopRequestingProposals}>
                    <Trans>Stop requesting</Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {stage === 'applying' && (
              <Information>
                <Trans>
                  Revalidating and applying the selected categories in one
                  undoable operation.
                </Trans>
              </Information>
            )}

            {stage === 'review' && (
              <>
                <View
                  style={{
                    alignItems: 'center',
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: 8,
                    justifyContent: 'space-between',
                  }}
                >
                  <Text aria-live="polite">
                    <Trans count={selectedProposalCount}>
                      {{ count: selectedProposalCount }} suggestions selected.
                      Only high-confidence suggestions are selected by default.
                    </Trans>
                  </Text>
                  <Button
                    isDisabled={selectableCandidateIds.every(id =>
                      selectedCandidateIds.has(id),
                    )}
                    onPress={() =>
                      setSelectedCandidateIds(new Set(selectableCandidateIds))
                    }
                  >
                    {showOnlyWithoutSuggestedCategory
                      ? t('Select all across the review')
                      : t('Select all')}
                  </Button>
                </View>
                <View style={{ gap: 8 }}>
                  <LabeledCheckbox
                    id="categorization-only-no-suggested-category"
                    checked={showOnlyWithoutSuggestedCategory}
                    onChange={event => {
                      setShowOnlyWithoutSuggestedCategory(
                        event.currentTarget.checked,
                      );
                      setReviewPage(0);
                    }}
                  >
                    <Trans>Show only rows with no suggested category</Trans>
                  </LabeledCheckbox>
                  {showOnlyWithoutSuggestedCategory &&
                    selectedProposalCount > 0 && (
                      <Text aria-live="polite">
                        {t(
                          'Selected suggestions hidden by this filter: {{count}}. Apply includes them.',
                          { count: selectedProposalCount },
                        )}
                      </Text>
                    )}
                </View>
                <View
                  data-testid="categorization-review-list"
                  style={{
                    border: `1px solid ${theme.tableBorder}`,
                    borderRadius: 6,
                    flex: '1 1 auto',
                    maxHeight: '50vh',
                    minHeight: 0,
                    overflowY: 'auto',
                  }}
                >
                  {filteredReviewRows.length === 0 && (
                    <Text role="status" style={{ padding: 12 }}>
                      <Trans>No rows without a suggested category.</Trans>
                    </Text>
                  )}
                  {visibleReviewRows.map(row => {
                    const isSelected = selectedCandidateIds.has(
                      row.candidate.candidateId,
                    );
                    const categorySelectId = `categorization-category-${row.candidate.candidateId}`;
                    return (
                      <View
                        key={row.candidate.candidateId}
                        data-testid="categorization-review-row"
                        style={{
                          borderBottom: `1px solid ${theme.tableBorder}`,
                          flexShrink: 0,
                          gap: 12,
                          padding: 12,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: 8,
                            '@media (max-width: 500px)': {
                              alignItems: 'stretch',
                              flexDirection: 'column',
                            },
                          }}
                        >
                          <LabeledCheckbox
                            id={`categorization-proposal-${row.candidate.candidateId}`}
                            checked={isSelected}
                            disabled={!row.proposal.categoryId}
                            onChange={event => {
                              const isChecked = event.currentTarget.checked;
                              setSelectedCandidateIds(previous => {
                                const next = new Set(previous);
                                if (isChecked) {
                                  next.add(row.candidate.candidateId);
                                } else {
                                  next.delete(row.candidate.candidateId);
                                }
                                return next;
                              });
                            }}
                            style={{
                              alignItems: 'flex-start',
                              flex: '1 1 100%',
                              minWidth: 0,
                            }}
                          >
                            <Text
                              style={{
                                fontWeight: 600,
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {row.candidate.description || row.candidate.payee}
                            </Text>
                          </LabeledCheckbox>
                          <Text style={{ color: theme.pageTextSubdued }}>
                            {row.candidate.direction === 'inflow'
                              ? t('Inflow')
                              : t('Outflow')}
                          </Text>
                          <FinancialText style={{ whiteSpace: 'nowrap' }}>
                            {row.candidate.direction === 'inflow' ? '+' : ''}
                            {format(row.candidate.amountInteger, 'financial')}
                          </FinancialText>
                          <Text
                            style={{
                              color: theme.pageTextSubdued,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {row.candidate.date}
                          </Text>
                        </View>
                        <View
                          style={{
                            flexDirection: 'row',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: 8,
                            '@media (max-width: 500px)': {
                              alignItems: 'stretch',
                              flexDirection: 'column',
                            },
                          }}
                        >
                          <Text
                            style={{
                              color: theme.pageTextSubdued,
                              flex: '1 1 180px',
                              minWidth: 0,
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {t('Current: {{category}}', {
                              category: row.candidate.currentCategoryId
                                ? categoriesById.get(
                                    row.candidate.currentCategoryId,
                                  )?.name || t('Unavailable category')
                                : t('Uncategorized'),
                            })}
                          </Text>
                          <View
                            style={{
                              alignItems: 'center',
                              flex: '1 1 280px',
                              flexDirection: 'row',
                              gap: 8,
                              minWidth: 0,
                              '@media (max-width: 500px)': {
                                alignItems: 'stretch',
                                flexDirection: 'column',
                              },
                            }}
                          >
                            <FormLabel
                              title={t('Category')}
                              htmlFor={categorySelectId}
                              style={{ flexShrink: 0, marginBottom: 0 }}
                            />
                            <Select
                              id={categorySelectId}
                              value={row.proposal.categoryId ?? ''}
                              options={categoryOptions}
                              onChange={categoryId => {
                                setReviewRows(previous =>
                                  previous.map(previousRow =>
                                    previousRow.candidate.candidateId ===
                                    row.candidate.candidateId
                                      ? {
                                          ...previousRow,
                                          proposal: {
                                            ...previousRow.proposal,
                                            categoryId: categoryId || null,
                                          },
                                        }
                                      : previousRow,
                                  ),
                                );
                                setSelectedCandidateIds(previous => {
                                  const next = new Set(previous);
                                  if (categoryId) {
                                    next.add(row.candidate.candidateId);
                                  } else {
                                    next.delete(row.candidate.candidateId);
                                  }
                                  return next;
                                });
                              }}
                              style={{
                                flex: '1 1 auto',
                                maxWidth: 360,
                                minWidth: 0,
                                width: '100%',
                              }}
                            />
                          </View>
                          <Text
                            style={{
                              color: theme.pageTextSubdued,
                              flex: '0 0 auto',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {t('{{confidence}} confidence', {
                              confidence: row.proposal.confidence,
                            })}
                          </Text>
                        </View>
                        <Text
                          style={{
                            color: theme.pageTextSubdued,
                            minWidth: 0,
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {row.proposal.explanation}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                {reviewPageCount > 1 && (
                  <View
                    style={{
                      alignItems: 'center',
                      flexDirection: 'row',
                      justifyContent: 'center',
                      gap: 8,
                    }}
                  >
                    <Button
                      isDisabled={currentReviewPage === 0}
                      onPress={() => setReviewPage(currentReviewPage - 1)}
                    >
                      <Trans>Previous</Trans>
                    </Button>
                    <Text>
                      {t('Page {{page}} of {{pageCount}}', {
                        page: currentReviewPage + 1,
                        pageCount: reviewPageCount,
                      })}
                    </Text>
                    <Button
                      isDisabled={currentReviewPage + 1 >= reviewPageCount}
                      onPress={() => setReviewPage(currentReviewPage + 1)}
                    >
                      <Trans>Next</Trans>
                    </Button>
                  </View>
                )}
                <ModalButtons
                  style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                >
                  <Button onPress={() => state.close()}>
                    <Trans>Cancel</Trans>
                  </Button>
                  <Button
                    variant="primary"
                    isDisabled={selectedProposalCount === 0}
                    onPress={() => void applySelectedProposals()}
                  >
                    <Trans count={selectedProposalCount}>
                      Apply {{ count: selectedProposalCount }} categories
                    </Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {stage === 'applied' && (
              <>
                <Information>
                  <Trans count={appliedTransactionIds.length}>
                    {{ count: appliedTransactionIds.length }} transactions were
                    categorized in one undoable operation.
                    {{ skipped: applySkippedCount }} stale or ineligible rows
                    were skipped.
                  </Trans>
                </Information>
                {appliedTransactionIds.length > 0 && (
                  <View style={{ gap: 8 }}>
                    <Text style={{ fontWeight: 600 }}>
                      <Trans>Optional merchant and category rules</Trans>
                    </Text>
                    <Text style={{ color: theme.pageTextSubdued }}>
                      <Trans>
                        Open Actual's Rule Editor to normalize the imported
                        merchant and reuse its category. No rule is created
                        unless you review and save it.
                      </Trans>
                    </Text>
                    {appliedTransactionIds.slice(0, 20).map(transactionId => {
                      const row = reviewRows.find(
                        item => item.candidate.transactionId === transactionId,
                      );
                      return (
                        <Button
                          key={transactionId}
                          onPress={() => {
                            state.close();
                            onCreateRule([transactionId], true);
                          }}
                          style={{ alignSelf: 'flex-start' }}
                        >
                          {t('Create merchant rule for {{description}}', {
                            description:
                              row?.candidate.description ||
                              row?.candidate.payee ||
                              t('transaction'),
                          })}
                        </Button>
                      );
                    })}
                  </View>
                )}
                <ModalButtons
                  style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                >
                  <Button
                    onPress={() => {
                      undo();
                      state.close();
                    }}
                    isDisabled={appliedTransactionIds.length === 0}
                  >
                    <Trans>Undo batch</Trans>
                  </Button>
                  <Button variant="primary" onPress={() => state.close()}>
                    <Trans>Done</Trans>
                  </Button>
                </ModalButtons>
              </>
            )}

            {error && <Text style={{ color: theme.errorText }}>{error}</Text>}
          </View>
        </>
      )}
    </Modal>
  );
}
