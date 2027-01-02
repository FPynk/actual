import { useEffect, useRef, useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { styles } from '@actual-app/components/styles';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';
import { maxAmazonAttachmentBatchSize } from '@actual-app/core/shared/amazon-notes';
import type { Query } from '@actual-app/core/shared/query';
import { v4 as uuidv4 } from 'uuid';

import { useFormat } from '#hooks/useFormat';
import { useNavigate } from '#hooks/useNavigate';
import { useSelectedItems } from '#hooks/useSelected';
import { transactions } from '#queries';
import { aqlQuery } from '#queries/aqlQuery';

import type { AmazonMatchingData, AmazonReviewRow } from './amazon-matcher';
import type { AmazonAttachmentSelection } from './amazon-notes';
import {
  findAmazonRegisterMatches,
  getAmazonRegisterScope,
} from './amazon-review-data';
import { AmazonExportUpload } from './AmazonExportUpload';
import { AmazonMatchReview } from './AmazonMatchReview';
import type { AmazonReviewSelection } from './AmazonMatchReview';
import { AmazonPdfUpload } from './AmazonPdfUpload';

export function AmazonReviewPage({
  accountId,
  accountName,
  onTransactionsChanged,
  query,
  showReconciled,
}: {
  accountId?: string;
  accountName: string;
  onTransactionsChanged: () => void;
  query: Query | undefined;
  showReconciled: boolean;
}) {
  const selectedIds = Array.from(useSelectedItems()).sort();
  return (
    <AmazonReviewSession
      key={JSON.stringify([
        accountId,
        accountName,
        query?.serialize(),
        showReconciled,
        selectedIds,
      ])}
      accountId={accountId}
      accountName={accountName}
      onTransactionsChanged={onTransactionsChanged}
      selectedIds={selectedIds}
      query={query}
      showReconciled={showReconciled}
    />
  );
}

type MatchStage =
  | { status: 'matching'; filename: string; source: 'pdf' | 'zip' }
  | { status: 'error' }
  | {
      status: 'results';
      filename: string;
      rows: AmazonReviewRow[];
      source: 'pdf' | 'zip';
      currency: string;
      unmatchedAvailableOrderCount: number;
    }
  | {
      status: 'success';
      filename: string;
      count: number;
      replacements: number;
      token: string;
    };

function AmazonReviewSession({
  accountId,
  accountName,
  onTransactionsChanged,
  selectedIds,
  query,
  showReconciled,
}: {
  accountId?: string;
  accountName: string;
  onTransactionsChanged: () => void;
  selectedIds: readonly string[];
  query: Query | undefined;
  showReconciled: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currencyCode = useFormat().currency.code;
  const selected = selectedIds.length;
  const [total, setTotal] = useState<number | 'error'>();
  const [stage, setStage] = useState<MatchStage>();
  const [format, setFormat] = useState<'pdf' | 'zip'>('pdf');
  const [staged, setStaged] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    entries: AmazonAttachmentSelection[];
    hiddenCount: number;
  }>();
  const [pdfPreview, setPdfPreview] = useState<AmazonReviewSelection>();
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const applyingRef = useRef(false);
  const activeRun = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    if (selected || !query) return;
    let active = true;
    const scope = getAmazonRegisterScope(query, showReconciled);
    void aqlQuery(scope.select('id')).then(
      ({ data }) => {
        if (active) setTotal(data.length);
      },
      () => {
        if (active) setTotal('error');
      },
    );
    return () => {
      active = false;
    };
  }, [query, selected, showReconciled]);

  useEffect(() => () => activeRun.current?.abort(), []);

  const isReviewing =
    stage?.status === 'results' ||
    stage?.status === 'matching' ||
    stage?.status === 'success';
  const hasUnconfirmedWork =
    stage?.status !== 'success' &&
    (staged || stage?.status === 'results' || stage?.status === 'matching');
  const pdfSelectedIds = new Set(pdfPreview?.selectedIds ?? []);
  const pdfReplacementCount =
    stage?.status === 'results'
      ? stage.rows.filter(
          row =>
            pdfSelectedIds.has(row.id) && row.status === 'previously-attached',
        ).length
      : 0;
  useEffect(() => {
    if (!hasUnconfirmedWork) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [hasUnconfirmedWork]);

  async function findMatches(
    data: AmazonMatchingData,
    filename: string,
    currency: string,
  ) {
    if (!query || activeRun.current) return;
    const controller = new AbortController();
    activeRun.current = controller;
    const source = 'source' in data && data.source === 'pdf' ? 'pdf' : 'zip';
    setStage({ status: 'matching', filename, source });
    try {
      const { rows, unmatchedAvailableOrderCount } =
        await findAmazonRegisterMatches({
          scope: getAmazonRegisterScope(
            selected ? transactions(accountId) : query,
            showReconciled,
          ),
          selectedIds,
          data,
          currency,
          signal: controller.signal,
        });
      if (!controller.signal.aborted) {
        setStage({
          status: 'results',
          filename,
          rows,
          source,
          currency,
          unmatchedAvailableOrderCount,
        });
      }
    } catch {
      if (!controller.signal.aborted) setStage({ status: 'error' });
    } finally {
      if (activeRun.current === controller) activeRun.current = undefined;
    }
  }

  function cancelMatching() {
    activeRun.current?.abort();
    activeRun.current = undefined;
    setStage(undefined);
  }

  async function confirmAttachments() {
    if (!confirmation || stage?.status !== 'results' || applyingRef.current) {
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    setApplyError('');
    try {
      const token = uuidv4();
      const result = await send('finance/amazon-attachments-apply', {
        selections: confirmation.entries,
        token,
      });
      if (result.status !== 'applied') {
        setApplyError(
          t(
            'The selection is stale or conflicts with existing Amazon details. No transactions were changed. Return to Accounts and start a new review.',
          ),
        );
        return;
      }
      onTransactionsChanged();
      setConfirmation(undefined);
      setStage({
        status: 'success',
        filename: stage.filename,
        count: result.count,
        replacements: confirmation.entries.filter(entry => entry.replace)
          .length,
        token,
      });
    } catch {
      onTransactionsChanged();
      setApplyError(
        t(
          'Could not verify the result. Refresh and check transaction Notes before retrying.',
        ),
      );
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  }

  return (
    <View style={styles.page}>
      <View
        style={{
          ...styles.pageContent,
          alignItems: 'stretch',
          gap: 16,
          flex: 1,
          minHeight: 0,
          paddingBottom: 12,
        }}
      >
        <View style={{ alignItems: 'flex-start' }}>
          <Button
            variant="bare"
            onPress={() =>
              hasUnconfirmedWork ? setConfirmLeave(true) : navigate(-1)
            }
          >
            <Trans>Back to Accounts</Trans>
          </Button>
        </View>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <h1 style={{ margin: 0 }}>
            <Trans>Amazon Review</Trans>
          </h1>
          <span style={{ color: theme.pageTextSubdued }}>
            <Trans>1 Upload → 2 Review matches</Trans>
          </span>
        </View>
        <output>
          {isReviewing
            ? t('{{accountName}} · {{filename}}', {
                accountName,
                filename: stage.filename,
              })
            : selected
              ? t('{{accountName}} · Selected transactions: {{count}}', {
                  count: selected,
                  accountName,
                })
              : total === 'error'
                ? t(
                    'Could not count transactions. Return to Accounts and try again.',
                  )
                : total == null
                  ? t('Counting transactions…')
                  : t('{{accountName}} · Transactions in scope: {{count}}', {
                      count: total,
                      accountName,
                    })}
        </output>
        {stage?.status === 'results' && (
          <div>
            {stage.source === 'pdf'
              ? t('Order history PDFs')
              : t('Amazon export ZIP')}
            {' · '}
            {stage.currency}
          </div>
        )}
        {stage?.status === 'results' && (
          <div>
            {selected
              ? t('Selected transactions: {{count}}', { count: selected })
              : typeof total === 'number'
                ? t('Transactions in scope: {{count}}', { count: total })
                : null}
          </div>
        )}
        {stage?.status === 'results' && (
          <div>
            {t('{{count}} available orders have no suggested transaction', {
              count: stage.unmatchedAvailableOrderCount,
            })}
          </div>
        )}
        {stage?.status !== 'success' && (
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 16 }}>
            {(['pdf', 'zip'] as const).map(option => (
              <Button
                key={option}
                variant={format === option ? 'primary' : undefined}
                aria-pressed={format === option}
                onPress={() => {
                  if (format === option) return;
                  if (
                    staged ||
                    stage?.status === 'results' ||
                    stage?.status === 'matching'
                  ) {
                    setConfirmSwitch(true);
                  } else {
                    setApplyError('');
                    setFormat(option);
                  }
                }}
              >
                {option === 'pdf'
                  ? t('Order history PDFs')
                  : t('Amazon export ZIP')}
              </Button>
            ))}
          </View>
        )}
        <div hidden={isReviewing}>
          {format === 'zip' ? (
            <AmazonExportUpload
              accountName={accountName}
              currencyCode={currencyCode}
              canMatch={Boolean(
                query &&
                (selected > 0 || (typeof total === 'number' && total > 0)),
              )}
              onFindMatches={(data, filename, currency) =>
                void findMatches(data, filename, currency)
              }
              onReset={cancelMatching}
              onStagedChange={setStaged}
            />
          ) : (
            <AmazonPdfUpload
              currencyCode={currencyCode}
              canMatch={Boolean(
                query &&
                (selected > 0 || (typeof total === 'number' && total > 0)),
              )}
              onFindMatches={(data, filename, currency) =>
                void findMatches(data, filename, currency)
              }
              onStagedChange={setStaged}
            />
          )}
        </div>
        {stage?.status === 'matching' && (
          <View
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              flex: 1,
              gap: 12,
            }}
          >
            <output>
              <strong>
                <Trans>Finding matches…</Trans>
              </strong>
            </output>
            <span>
              <Trans>
                Comparing Amazon orders and refunds with your transactions.
              </Trans>
            </span>
            <Button onPress={cancelMatching}>
              <Trans>Cancel</Trans>
            </Button>
          </View>
        )}
        {stage?.status === 'error' && (
          <div role="alert">
            <Trans>
              Could not find matches. Try again. No transactions were changed.
            </Trans>
          </div>
        )}
        {stage?.status === 'results' && stage.rows.length > 0 && (
          <Button
            style={{ alignSelf: 'flex-start' }}
            onPress={() => setConfirmReturn(true)}
          >
            <Trans>Back to upload</Trans>
          </Button>
        )}
        {stage?.status === 'results' &&
          (stage.rows.length ? (
            <AmazonMatchReview
              rows={stage.rows}
              actualAmountScale={stage.source === 'pdf'}
              onPreviewSelected={
                stage.source === 'pdf' ? setPdfPreview : undefined
              }
              onAttachSelected={
                stage.source === 'pdf'
                  ? undefined
                  : ({ selectedIds: ids, entries, hiddenCount }) => {
                      if (entries.length > maxAmazonAttachmentBatchSize) {
                        setApplyError(
                          t(
                            'Select 1,000 or fewer transactions at a time. Deselect some and attach them in another batch.',
                          ),
                        );
                        return;
                      }
                      if (entries.length !== ids.length) {
                        setApplyError(
                          t(
                            'Some selections are unavailable. Start a new review.',
                          ),
                        );
                        return;
                      }
                      setApplyError('');
                      setConfirmation({ entries, hiddenCount });
                    }
              }
            />
          ) : (
            <View style={{ gap: 12 }}>
              <output>
                <Trans>
                  No eligible Amazon transactions were found in this scope.
                </Trans>
              </output>
              <Button
                style={{ alignSelf: 'flex-start' }}
                onPress={cancelMatching}
              >
                <Trans>Back to upload</Trans>
              </Button>
            </View>
          ))}
        {applyError && !confirmation && <div role="alert">{applyError}</div>}
        {stage?.status === 'success' && (
          <View style={{ gap: 12 }}>
            <output>
              {t('{{count}} transactions updated.', { count: stage.count })}
            </output>
            <div>
              {t(
                '{{newCount}} new attachments · {{replacements}} replacements',
                {
                  newCount: stage.count - stage.replacements,
                  replacements: stage.replacements,
                },
              )}
            </div>
            <div>
              <Trans>
                Undo restores the previous notes for the whole batch, provided
                they have not changed since.
              </Trans>
            </div>
            <Button
              onPress={async () => {
                if (applyingRef.current) return;
                applyingRef.current = true;
                setApplying(true);
                try {
                  const result = await send('finance/amazon-attachments-undo', {
                    token: stage.token,
                  });
                  onTransactionsChanged();
                  setApplyError(
                    result.undone
                      ? t('Amazon attachments undone.')
                      : t(
                          'Undo is no longer available because the latest change is different.',
                        ),
                  );
                  setStage(undefined);
                } catch {
                  onTransactionsChanged();
                  setApplyError(
                    t(
                      'Could not verify whether undo completed. Check transaction Notes before retrying.',
                    ),
                  );
                } finally {
                  applyingRef.current = false;
                  setApplying(false);
                }
              }}
              isDisabled={applying}
            >
              <Trans>Undo</Trans>
            </Button>
          </View>
        )}
      </View>
      {confirmSwitch && (
        <ModalOverlay
          isOpen
          onOpenChange={open => {
            if (!open) setConfirmSwitch(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable>
            <Dialog
              aria-label={t('Switch upload format?')}
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2>
                <Trans>Switch upload format?</Trans>
              </h2>
              <p>
                <Trans>
                  Your staged files and results will be discarded. Switching
                  formats will not change transactions.
                </Trans>
              </p>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'flex-end',
                  gap: 8,
                }}
              >
                <Button onPress={() => setConfirmSwitch(false)}>
                  <Trans>Keep files</Trans>
                </Button>
                <Button
                  variant="primary"
                  onPress={() => {
                    cancelMatching();
                    setApplyError('');
                    setStaged(false);
                    setFormat(format === 'pdf' ? 'zip' : 'pdf');
                    setConfirmSwitch(false);
                  }}
                >
                  <Trans>Discard and switch</Trans>
                </Button>
              </View>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
      {confirmReturn && (
        <ModalOverlay
          isOpen
          onOpenChange={open => {
            if (!open) setConfirmReturn(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable>
            <Dialog
              aria-label={t('Return to upload?')}
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2>
                <Trans>Return to upload?</Trans>
              </h2>
              <p>
                <Trans>
                  Your review choices will be discarded, but your staged files
                  will remain. No transactions will be changed.
                </Trans>
              </p>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'flex-end',
                  gap: 8,
                }}
              >
                <Button onPress={() => setConfirmReturn(false)}>
                  <Trans>Keep reviewing</Trans>
                </Button>
                <Button
                  variant="primary"
                  onPress={() => {
                    setConfirmReturn(false);
                    cancelMatching();
                  }}
                >
                  <Trans>Discard review</Trans>
                </Button>
              </View>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
      {pdfPreview && stage?.status === 'results' && (
        <ModalOverlay
          isOpen
          onOpenChange={open => {
            if (!open) setPdfPreview(undefined);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable>
            <Dialog
              aria-label={t('Review selected PDF matches')}
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2>
                <Trans>Review selected PDF matches</Trans>
              </h2>
              <p>
                {t('New attachments: {{count}}', {
                  count: pdfPreview.selectedIds.length - pdfReplacementCount,
                })}
              </p>
              <p>
                {t('Replacements: {{count}}', { count: pdfReplacementCount })}
              </p>
              <p>
                {t(
                  'Total transactions: {{count}} · Hidden by filters: {{hidden}}',
                  {
                    count: pdfPreview.selectedIds.length,
                    hidden: pdfPreview.hiddenCount,
                  },
                )}
              </p>
              <p>
                <Trans>
                  PDF attachment saving is not available yet. No transactions
                  have been changed.
                </Trans>
              </p>
              <Button onPress={() => setPdfPreview(undefined)}>
                <Trans>Keep reviewing</Trans>
              </Button>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
      {confirmation && (
        <ModalOverlay
          isOpen
          onOpenChange={open => {
            if (!open && !applying) setConfirmation(undefined);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable={!applying}>
            <Dialog
              aria-label={t('Confirm Amazon attachments')}
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2>
                <Trans>Confirm Amazon attachments</Trans>
              </h2>
              <p>
                {t('New attachments: {{count}}', {
                  count: confirmation.entries.filter(entry => !entry.replace)
                    .length,
                })}
              </p>
              <p>
                {t('Replacements: {{count}}', {
                  count: confirmation.entries.filter(entry => entry.replace)
                    .length,
                })}
              </p>
              <p>
                {t(
                  'Total transactions: {{count}} · Hidden by filters: {{hidden}}',
                  {
                    count: confirmation.entries.length,
                    hidden: confirmation.hiddenCount,
                  },
                )}
              </p>
              <p>
                <Trans>
                  Your personal Notes, amounts, payees and categories remain
                  unchanged.
                </Trans>
              </p>
              {applyError && <div role="alert">{applyError}</div>}
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'flex-end',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <Button
                  isDisabled={applying}
                  onPress={() => setConfirmation(undefined)}
                >
                  <Trans>Cancel</Trans>
                </Button>{' '}
                <Button
                  variant="primary"
                  isDisabled={applying}
                  onPress={() => void confirmAttachments()}
                >
                  <Trans>Confirm attachments</Trans>
                </Button>
              </View>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
      {confirmLeave && (
        <ModalOverlay
          isOpen
          onOpenChange={open => {
            if (!open) setConfirmLeave(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable>
            <Dialog
              aria-label={t('Discard unfinished review?')}
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2 style={{ margin: 0 }}>
                <Trans>Discard unfinished review?</Trans>
              </h2>
              <p>
                <Trans>
                  You'll lose this export and your unconfirmed selections. No
                  transactions have changed.
                </Trans>
              </p>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'flex-end',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <Button onPress={() => setConfirmLeave(false)}>
                  <Trans>Keep reviewing</Trans>
                </Button>
                <Button
                  variant="primary"
                  onPress={() => {
                    cancelMatching();
                    void navigate(-1);
                  }}
                >
                  <Trans>Discard and leave</Trans>
                </Button>
              </View>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </View>
  );
}
