import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';

import { AmazonExportError, readAmazonExport } from './amazon-export';
import type { AmazonExport } from './amazon-export';

type Upload =
  | { status: 'reading'; filename: string }
  | { status: 'ready'; filename: string; data: AmazonExport }
  | { status: 'error'; message: string };

export function AmazonExportUpload() {
  const { t } = useTranslation();
  const [upload, setUpload] = useState<Upload>();
  const input = useRef<HTMLInputElement>(null);
  const activeRead = useRef<AbortController | null>(null);

  useEffect(() => () => activeRead.current?.abort(), []);

  async function openFiles(files: FileList | null) {
    if (!files?.length) return;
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
        maxWidth: 720,
        alignItems: 'flex-start',
        gap: 16,
      }}
    >
      <View
        style={{
          border: '1px dashed ' + theme.tableBorder,
          borderRadius: 8,
          padding: 24,
          width: '100%',
          alignItems: 'center',
          gap: 12,
        }}
        onDragOver={event => event.preventDefault()}
        onDrop={event => {
          event.preventDefault();
          void openFiles(event.dataTransfer.files);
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
        <Button variant="primary" onPress={() => input.current?.click()}>
          <Trans>Choose Amazon ZIP</Trans>
        </Button>
        <div>
          <Trans>
            Or drop one original Amazon export ZIP here. No need to unzip it
            first.
          </Trans>
        </div>
        <div>
          <Trans>
            Actual reads the order and refund CSVs on this device. Nothing is
            uploaded.
          </Trans>
        </div>
      </View>

      {upload?.status === 'error' && <div role="alert">{upload.message}</div>}
      {upload && upload.status !== 'error' && (
        <>
          <View
            style={{
              flexDirection: 'row',
              gap: 12,
              alignItems: 'center',
              maxWidth: '100%',
            }}
          >
            <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
              {upload.filename}
            </span>
            <Button
              onPress={() => {
                activeRead.current?.abort();
                setUpload(undefined);
              }}
            >
              {upload.status === 'reading' ? (
                <Trans>Cancel reading</Trans>
              ) : (
                <Trans>Remove ZIP</Trans>
              )}
            </Button>
          </View>
          {upload.status === 'reading' ? (
            <output>
              <Trans>Reading Amazon export…</Trans>
            </output>
          ) : (
            <ExportSummary data={upload.data} />
          )}
        </>
      )}
    </View>
  );
}

function ExportSummary({ data }: { data: AmazonExport }) {
  const { t } = useTranslation();
  const orders = new Set(
    data.orderItems.map(item => JSON.stringify([item.orderId, item.currency])),
  ).size;
  return (
    <output style={{ display: 'grid', gap: 8 }}>
      <strong>
        <Trans>Amazon export ready</Trans>
      </strong>
      <div>
        {t(
          'Order History.csv: Orders found: {{orders}} · Item rows: {{items}}',
          {
            orders,
            items: data.orderItems.length,
          },
        )}
      </div>
      <div>
        {data.refunds
          ? t('Refund Details.csv: {{count}} completed refunds', {
              count: data.refunds.length,
            })
          : t('No refund details found. Purchases only.')}
      </div>
      <div>
        {data.hasDestinations ? (
          <Trans>Your Orders.Returns.1.csv: found</Trans>
        ) : (
          <Trans>
            No refund destinations found. Refund destinations are unknown.
          </Trans>
        )}
      </div>
      <div>
        {t(
          'Skipped rows: {{cancelled}} cancelled, {{zeroQuantity}} zero quantity, {{refunds}} incomplete refunds.',
          data.skipped,
        )}
      </div>
      <div>
        <Trans>
          Matching is not available yet. No transactions were changed.
        </Trans>
      </div>
    </output>
  );
}
