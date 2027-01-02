import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { getCurrency } from '@actual-app/core/shared/currencies';
import { css } from '@emotion/css';

import { AmazonExportError, readAmazonExport } from './amazon-export';
import type { AmazonExport } from './amazon-export';
import { summarizeAmazonExport } from './amazon-matcher';

type Upload =
  | { status: 'reading'; filename: string }
  | { status: 'ready'; filename: string; data: AmazonExport }
  | { status: 'error'; message: string };

export function AmazonExportUpload({
  accountName,
  currencyCode,
  canMatch,
  onFindMatches,
  onReset,
  onStagedChange,
}: {
  accountName: string;
  currencyCode: string;
  canMatch: boolean;
  onFindMatches: (
    data: AmazonExport,
    filename: string,
    currency: string,
  ) => void;
  onReset: () => void;
  onStagedChange: (staged: boolean) => void;
}) {
  const { t } = useTranslation();
  const [upload, setUpload] = useState<Upload>();
  const input = useRef<HTMLInputElement>(null);
  const activeRead = useRef<AbortController | null>(null);

  useEffect(() => () => activeRead.current?.abort(), []);
  useEffect(() => onStagedChange(Boolean(upload)), [upload, onStagedChange]);

  async function openFiles(files: FileList | null) {
    if (!files?.length) return;
    onReset();
    activeRead.current?.abort();
    const file = files[0];
    if (files.length !== 1 || !file.name.toLowerCase().endsWith('.zip')) {
      setUpload({
        status: 'error',
        message: t('Choose one original Amazon export ZIP.'),
      });
      return;
    }

    const controller = new AbortController();
    activeRead.current = controller;
    setUpload({ status: 'reading', filename: file.name });

    try {
      const data = await readAmazonExport(file, controller.signal);
      if (!controller.signal.aborted) {
        setUpload({ status: 'ready', filename: file.name, data });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const code =
        error instanceof AmazonExportError ? error.code : 'invalid-zip';
      const messages = {
        'invalid-zip': t(
          'Could not read this ZIP. Download a fresh Amazon export and try again.',
        ),
        'too-large': t(
          'This export exceeds the size limit. Request a smaller Amazon orders export.',
        ),
        'missing-orders': t(
          'Order History.csv not found. Choose an Amazon orders ZIP.',
        ),
        orders: t(
          'Could not read Order History.csv. Choose an unmodified Amazon orders ZIP.',
        ),
        refunds: t(
          'Could not read Refund Details.csv. Choose an unmodified Amazon orders ZIP.',
        ),
        destinations: t(
          'Could not read Your Orders.Returns.1.csv. Choose an unmodified Amazon orders ZIP.',
        ),
      };
      setUpload({ status: 'error', message: messages[code] });
    }
  }

  return (
    <View
      style={{
        width: '100%',
        maxWidth: 1000,
        alignSelf: 'center',
        gap: 16,
      }}
    >
      <View
        style={{
          gap: 12,
        }}
      >
        <input
          ref={input}
          type="file"
          accept=".zip"
          aria-label={t('Amazon export ZIP')}
          hidden
          onChange={event => {
            void openFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
        <h2 style={{ margin: 0 }}>
          <Trans>Choose your Amazon orders export</Trans>
        </h2>
        <span style={{ color: theme.pageTextLight }}>
          <Trans>
            Use the original ZIP from Amazon. No need to unzip it or choose
            individual files.
          </Trans>
        </span>
        {upload?.status !== 'ready' && (
          <View
            style={{
              border: '1px dashed ' + theme.formInputBorder,
              borderRadius: 8,
              padding: 24,
              alignItems: 'center',
              textAlign: 'center',
              gap: 12,
            }}
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
              event.preventDefault();
              void openFiles(event.dataTransfer.files);
            }}
          >
            <Button variant="primary" onPress={() => input.current?.click()}>
              <Trans>Choose Amazon ZIP</Trans>
            </Button>
            <div>
              <Trans>Or drop one original Amazon export ZIP here.</Trans>
            </div>
            <div>
              <Trans>
                Actual reads the CSVs on this device. Nothing is uploaded.
              </Trans>
            </div>
          </View>
        )}
      </View>

      {upload?.status === 'error' && <div role="alert">{upload.message}</div>}
      {upload?.status === 'reading' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <output>
            <Trans>Reading Amazon export…</Trans>
          </output>
          <Button
            onPress={() => {
              activeRead.current?.abort();
              setUpload(undefined);
            }}
          >
            <Trans>Cancel reading</Trans>
          </Button>
        </View>
      )}
      {upload?.status === 'ready' && (
        <ExportSummary
          accountName={accountName}
          currencyCode={currencyCode}
          canMatch={canMatch}
          data={upload.data}
          filename={upload.filename}
          onRemove={() => {
            setUpload(undefined);
            onReset();
          }}
          onFindMatches={currency =>
            onFindMatches(upload.data, upload.filename, currency)
          }
        />
      )}
    </View>
  );
}

function ExportSummary({
  accountName,
  currencyCode,
  canMatch,
  data,
  filename,
  onRemove,
  onFindMatches,
}: {
  accountName: string;
  currencyCode: string;
  canMatch: boolean;
  data: AmazonExport;
  filename: string;
  onRemove: () => void;
  onFindMatches: (currency: string) => void;
}) {
  const { t } = useTranslation();
  const [chosenCurrency, setChosenCurrency] = useState('');
  const { positiveOrders, excludedGiftRefunds } = summarizeAmazonExport(data);
  const exportCurrencies = Array.from(
    new Set([
      ...data.orderItems.map(item => item.currency.trim().toUpperCase()),
      ...(data.refunds ?? []).map(refund =>
        refund.currency.trim().toUpperCase(),
      ),
    ]),
  )
    .filter(Boolean)
    .sort();
  const currencies = exportCurrencies.filter(code => {
    const candidate = getCurrency(code);
    return (
      candidate.code === code &&
      candidate.decimalPlaces === getCurrency('').decimalPlaces
    );
  });
  const currency = currencyCode || chosenCurrency;
  const requiresCurrency = !currencyCode && exportCurrencies.length > 0;
  const ready =
    canMatch && (!requiresCurrency || currencies.includes(currency));
  return (
    <>
      <View
        style={{
          backgroundColor: theme.tableBackground,
          border: '1px solid ' + theme.formInputBorder,
          borderRadius: 8,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            padding: '12px 16px',
            borderBottom: '1px solid ' + theme.tableBorder,
          }}
        >
          <strong style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
            {filename}
          </strong>
          <Button aria-label={t('Remove ZIP')} onPress={onRemove}>
            <Trans>Remove ZIP</Trans>
          </Button>
        </View>
        <output style={{ display: 'block' }}>
          <FileStatus
            name={t('Order history')}
            found
            detail={
              positiveOrders === 1
                ? t('1 positive order total')
                : t('{{count}} positive order totals', {
                    count: positiveOrders,
                  })
            }
          />
          <FileStatus
            name={t('Refund details')}
            found={data.refunds !== null}
            detail={
              data.refunds
                ? t('{{count}} completed refund records', {
                    count: data.refunds.length,
                  })
                : t('No refund details found. Purchases only.')
            }
          />
          <FileStatus
            name={t('Refund destinations')}
            found={data.hasDestinations}
            detail={
              data.hasDestinations
                ? excludedGiftRefunds === 1
                  ? t('1 gift certificate refund excluded')
                  : t('{{count}} gift certificate refunds excluded', {
                      count: excludedGiftRefunds,
                    })
                : t(
                    'No refund destinations found. Refund destinations are unknown.',
                  )
            }
          />
        </output>
      </View>
      <small style={{ color: theme.pageTextLight }}>
        {t(
          'Skipped rows: {{cancelled}} cancelled, {{zeroQuantity}} zero quantity, {{refunds}} incomplete refunds.',
          data.skipped,
        )}
      </small>
      {requiresCurrency && currencies.length > 0 && (
        <label
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <Trans>Currency of the transactions in this budget</Trans>
          <select
            value={chosenCurrency}
            onChange={event => setChosenCurrency(event.currentTarget.value)}
            style={{
              backgroundColor: theme.formInputBackground,
              color: theme.formInputText,
              border: '1px solid ' + theme.formInputBorder,
              padding: 6,
              borderRadius: 4,
            }}
          >
            <option value="">
              <Trans>Choose currency</Trans>
            </option>
            {currencies.map(code => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
      )}
      <output>
        {ready
          ? t('Ready to compare with Amazon transactions in {{accountName}}.', {
              accountName,
            })
          : !canMatch
            ? t('No transactions are available to compare in this scope.')
            : currencies.length === 0
              ? t(
                  'Choose your budget currency in Settings before comparing amounts from this export.',
                )
              : t(
                  'Choose your budget currency to compare amounts in the same currency.',
                )}
      </output>
      <View style={{ alignItems: 'flex-end' }}>
        <Button
          variant="primary"
          isDisabled={!ready}
          onPress={() => onFindMatches(currency)}
        >
          <Trans>Find matches</Trans>
        </Button>
      </View>
    </>
  );
}

function FileStatus({
  name,
  detail,
  found,
}: {
  name: string;
  detail: string;
  found: boolean;
}) {
  return (
    <div
      className={css({
        display: 'grid',
        gridTemplateColumns: 'minmax(140px, 1fr) minmax(0, 2fr) auto',
        alignItems: 'center',
        gap: 12,
        padding: '14px 16px',
        '&:not(:last-child)': {
          borderBottom: '1px solid ' + theme.tableBorder,
        },
        '@media (max-width: 560px)': {
          gridTemplateColumns: '1fr auto',
          gap: '4px 12px',
          '& > :nth-child(2)': { gridRow: 2, gridColumn: '1 / -1' },
        },
      })}
    >
      <strong>{name}</strong>
      <span style={{ color: theme.tableTextSubdued }}>{detail}</span>
      <strong
        style={{ color: found ? theme.noticeText : theme.tableTextSubdued }}
      >
        {found ? <Trans>✓ Found</Trans> : <Trans>Not found</Trans>}
      </strong>
    </div>
  );
}
