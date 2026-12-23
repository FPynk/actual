import { useEffect, useRef, useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { styles } from '@actual-app/components/styles';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import type { Query } from '@actual-app/core/shared/query';

import { useFormat } from '#hooks/useFormat';
import { useNavigate } from '#hooks/useNavigate';
import { useSelectedItems } from '#hooks/useSelected';
import { transactions } from '#queries';
import { aqlQuery } from '#queries/aqlQuery';

import type { AmazonExport } from './amazon-export';
import type { AmazonReviewRow } from './amazon-matcher';
import {
  findAmazonRegisterMatches,
  getAmazonRegisterScope,
} from './amazon-review-data';
import { AmazonExportUpload } from './AmazonExportUpload';
import { AmazonMatchReview } from './AmazonMatchReview';

export function AmazonReviewPage({
  accountId,
  accountName,
  query,
  showReconciled,
}: {
  accountId?: string;
  accountName: string;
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
      selectedIds={selectedIds}
      query={query}
      showReconciled={showReconciled}
    />
  );
}

type MatchStage =
  | { status: 'matching'; filename: string }
  | { status: 'error' }
  | { status: 'results'; filename: string; rows: AmazonReviewRow[] };

function AmazonReviewSession({
  accountId,
  accountName,
  selectedIds,
  query,
  showReconciled,
}: {
  accountId?: string;
  accountName: string;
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
  const [confirmLeave, setConfirmLeave] = useState(false);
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
    stage?.status === 'results' || stage?.status === 'matching';
  useEffect(() => {
    if (!isReviewing) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [isReviewing]);

  async function findMatches(
    data: AmazonExport,
    filename: string,
    currency: string,
  ) {
    if (!query || activeRun.current) return;
    const controller = new AbortController();
    activeRun.current = controller;
    setStage({ status: 'matching', filename });
    try {
      const rows = await findAmazonRegisterMatches({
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
        setStage({ status: 'results', filename, rows });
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
            onPress={() => (isReviewing ? setConfirmLeave(true) : navigate(-1))}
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
            <Trans>1 Upload ZIP → 2 Review matches</Trans>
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
        <div hidden={isReviewing}>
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
          />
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
        {stage?.status === 'results' &&
          (stage.rows.length ? (
            <AmazonMatchReview rows={stage.rows} />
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
      </View>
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
