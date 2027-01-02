import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { currencies, getCurrency } from '@actual-app/core/shared/currencies';

import type { AmazonMatchingData } from './amazon-matcher';
import { MAX_AMAZON_PDF_FILES, readAmazonPdfBatch } from './amazon-pdf-import';

type Batch = Awaited<ReturnType<typeof readAmazonPdfBatch>>;

export function AmazonPdfUpload({
  currencyCode,
  canMatch,
  onStagedChange,
  onFindMatches,
}: {
  currencyCode: string;
  canMatch: boolean;
  onStagedChange: (staged: boolean) => void;
  onFindMatches: (
    data: AmazonMatchingData,
    filename: string,
    currency: string,
  ) => void;
}) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<File[]>([]);
  const [currency, setCurrency] = useState('');
  const [batch, setBatch] = useState<Batch>();
  const [processing, setProcessing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const currencyCompatible =
    Boolean(currency) &&
    (currencyCode
      ? currency === currencyCode
      : getCurrency(currency).decimalPlaces === getCurrency('').decimalPlaces);

  useEffect(() => {
    onStagedChange(files.length > 0);
  }, [files.length, onStagedChange]);

  useEffect(() => {
    active.current?.abort();
    setBatch(undefined);
    setError('');
    if (!files.length || !currencyCompatible) {
      setProcessing(false);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setProcessing(true);
    void readAmazonPdfBatch(files, currency, controller.signal)
      .then(
        result => {
          if (!controller.signal.aborted) setBatch(result);
        },
        () => {
          if (!controller.signal.aborted) {
            setError(t('Could not process these PDFs. Try again.'));
          }
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setProcessing(false);
      });
    return () => controller.abort();
  }, [files, currency, currencyCompatible, retry, t]);

  function addFiles(incoming: FileList | null) {
    if (!incoming?.length) return;
    const additions = Array.from(incoming);
    if (additions.some(file => !file.name.toLowerCase().endsWith('.pdf'))) {
      setError(t('Choose PDF files only.'));
      return;
    }
    if (files.length + additions.length > MAX_AMAZON_PDF_FILES) {
      setError(t('Choose no more than 20 PDF files.'));
      return;
    }
    active.current?.abort();
    setError('');
    setBatch(undefined);
    setFiles(previous => [...previous, ...additions]);
  }

  function describeError(code: string) {
    switch (code) {
      case 'ambiguous-header':
        return t(
          'An order ID could not be determined. Re-export or remove this PDF.',
        );
      case 'no-text':
        return t(
          'This PDF has no readable text. Export the order history again.',
        );
      case 'password-protected':
        return t('This PDF is password protected. Choose an unlocked export.');
      case 'too-large':
      case 'too-many-pages':
      case 'too-many-items':
      case 'too-much-text':
      case 'too-many-orders':
        return t(
          'This PDF exceeds a processing limit. Export a smaller date range.',
        );
      default:
        return t('Could not read this file. Remove it or retry.');
    }
  }

  return (
    <View
      style={{ width: '100%', maxWidth: 1000, alignSelf: 'center', gap: 16 }}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        addFiles(event.dataTransfer.files);
      }}
    >
      <label
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
        }}
      >
        <Trans>Currency of these orders</Trans>
        <select
          value={currency}
          onChange={event => {
            active.current?.abort();
            setCurrency(event.currentTarget.value);
          }}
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
          {currencies
            .filter(item => item.code)
            .map(item => (
              <option key={item.code} value={item.code}>
                {item.code} — {item.name}
              </option>
            ))}
        </select>
      </label>
      <small style={{ color: theme.pageTextLight }}>
        <Trans>Required for all PDFs in this batch.</Trans>
      </small>
      {currency && !currencyCompatible && (
        <div role="alert">
          {currencyCode
            ? t(
                'Choose the budget currency ({{currency}}) to compare these orders.',
                { currency: currencyCode },
              )
            : t(
                'Set this currency in budget settings before comparing amounts with a different decimal scale.',
              )}
        </div>
      )}
      <h2 style={{ margin: 0 }}>
        <Trans>Choose Amazon order history PDFs</Trans>
      </h2>
      <span style={{ color: theme.pageTextLight }}>
        <Trans>
          Select or drop text-based PDFs together. Multi-page PDFs are accepted.
        </Trans>
      </span>
      <input
        ref={input}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        hidden
        aria-label={t('Amazon order history PDFs')}
        onChange={event => {
          addFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      {files.length === 0 ? (
        <View
          style={{
            border: '1px dashed ' + theme.formInputBorder,
            borderRadius: 8,
            padding: 24,
            alignItems: 'center',
            textAlign: 'center',
            gap: 12,
          }}
        >
          <Button variant="primary" onPress={() => input.current?.click()}>
            <Trans>Choose PDFs</Trans>
          </Button>
          <div>
            <Trans>Or drop up to 20 Amazon order history PDFs here.</Trans>
          </div>
          <div>
            <Trans>
              Actual reads the PDFs on this device. Nothing is uploaded.
            </Trans>
          </div>
        </View>
      ) : (
        <Button
          style={{ alignSelf: 'flex-start' }}
          onPress={() => input.current?.click()}
        >
          <Trans>Add PDFs</Trans>
        </Button>
      )}
      {files.map((file, index) => {
        const result = batch?.files[index];
        return (
          <View
            key={`${index}:${file.name}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              padding: '12px 16px',
              border: '1px solid ' + theme.formInputBorder,
              borderRadius: 4,
              backgroundColor: theme.tableBackground,
            }}
          >
            <strong
              style={{
                overflowWrap: 'anywhere',
                minWidth: 0,
                flex: '1 1 200px',
              }}
            >
              {file.name}
            </strong>
            <span style={{ flex: '1 1 220px' }}>
              {processing
                ? t('Processing…')
                : result
                  ? 'error' in result
                    ? describeError(result.error)
                    : t(
                        'Ready · {{valid}} orders · {{skipped}} skipped · {{duplicates}} duplicates · {{conflicts}} conflicts',
                        {
                          valid: result.validCount,
                          skipped: result.skippedCount,
                          duplicates: result.duplicateCount,
                          conflicts: result.conflictingCount,
                        },
                      )
                  : t('Waiting for a compatible currency')}
            </span>
            <Button
              aria-label={t('Remove {{filename}}', { filename: file.name })}
              onPress={() => {
                active.current?.abort();
                setBatch(undefined);
                setFiles(previous => previous.filter((_, i) => i !== index));
              }}
            >
              <Trans>Remove</Trans>
            </Button>
          </View>
        );
      })}
      <div aria-live="polite">
        {processing && t('Reading PDF files…')}
        {error && <div role="alert">{error}</div>}
      </div>
      {batch?.files.some(file => 'error' in file) && (
        <Button onPress={() => setRetry(value => value + 1)}>
          <Trans>Retry PDFs</Trans>
        </Button>
      )}
      {batch && (
        <output>
          {t(
            '{{orders}} orders ready · {{skipped}} skipped · {{duplicates}} duplicates · {{conflicts}} conflicting orders excluded',
            {
              orders: batch.orders.length,
              skipped: batch.skippedCount,
              duplicates: batch.duplicateCount,
              conflicts: batch.conflictingOrderIds.length,
            },
          )}
        </output>
      )}
      <small style={{ color: theme.pageTextLight }}>
        <Trans>Purchases only. No refunds are matched from PDFs.</Trans>
      </small>
      <View style={{ alignItems: 'flex-end' }}>
        <Button
          variant="primary"
          isDisabled={
            !canMatch || !currencyCompatible || processing || !batch?.ready
          }
          onPress={() =>
            batch &&
            onFindMatches(
              { source: 'pdf', orders: batch.orders },
              files.map(file => file.name).join(', '),
              currency,
            )
          }
        >
          <Trans>Find matches</Trans>
        </Button>
      </View>
    </View>
  );
}
