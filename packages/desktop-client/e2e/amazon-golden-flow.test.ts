import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

import { addE2EInitScripts, expect, test } from './fixtures';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

test('attaches one synthetic Amazon order to a matching transaction', async ({
  browser,
}) => {
  const video = process.env.AMAZON_DEMO_VIDEO === '1';
  const context = await browser.newContext({
    baseURL:
      process.env.E2E_START_URL ??
      `http://localhost:${process.env.E2E_PORT || '3001'}`,
    viewport: { width: 1440, height: 900 },
    ...(video
      ? {
          recordVideo: {
            dir: test.info().outputPath('video'),
            size: { width: 1440, height: 900 },
          },
        }
      : {}),
  });
  await addE2EInitScripts(context);
  const page = await context.newPage();
  const pauseForVideo = async () => {
    if (video) await page.waitForTimeout(1800);
  };

  try {
    await page.goto('/');
    await new ConfigurationPage(page).createTestFile();
    await page.evaluate(async () => {
      const account = (await window.$send('accounts-get')).find(
        row => row.name === 'Bank of America',
      );
      if (!account) throw new Error('Missing synthetic demo account');
      const payee = await window.$send('payee-create', {
        name: 'Amazon Mktpl*DEMO',
      });
      await window.$send('transactions-batch-update', {
        added: [
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: -5311,
            notes: 'Synthetic Amazon demo transaction',
          },
        ],
      });
    });
    const account = await new Navigation(page).goToAccountPage(
      'Bank of America',
    );
    await account.waitFor();
    await page
      .getByPlaceholder('Search', { exact: true })
      .fill('Synthetic Amazon demo transaction');
    await pauseForVideo();

    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          '112-1234567-1234567,USD,Synthetic kettle,30.86,2026-11-30,2026-12-01,Closed,1',
          '112-1234567-1234567,USD,Synthetic kitchen tools,22.25,2026-11-30,2026-12-01,Closed,1',
        ].join('\n'),
      ),
    );
    await writer.add(
      'Your Returns & Refunds/Refund Details.csv',
      new TextReader(
        'Order ID,Currency,Refund Amount,Refund Date,Payment Status\n',
      ),
    );
    await writer.add(
      'Additional Data/Your Orders.Returns.1/Your Orders.Returns.1.csv',
      new TextReader(
        'Order ID,Currency Code,Refund Amount,Refund Destination\n',
      ),
    );
    const zip = await writer.close();
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await pauseForVideo();
    await page.getByLabel('Amazon export ZIP').setInputFiles({
      name: 'synthetic-amazon-export.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await expect(page.getByText('✓ Found', { exact: true })).toHaveCount(3);
    const currency = page.getByLabel(
      'Currency of the transactions in this budget',
    );
    if (await currency.isVisible()) await currency.selectOption('USD');
    await pauseForVideo();
    await page.getByRole('button', { name: 'Find matches' }).click();
    const results = page.getByRole('region', { name: 'Amazon match results' });
    await expect(results.getByText('Synthetic kettle')).toBeVisible();
    await expect(results.getByText('Synthetic kitchen tools')).toBeVisible();
    await pauseForVideo();
    await results.getByRole('button', { name: /Attach selected/ }).click();
    const confirmation = page.getByRole('dialog', {
      name: 'Confirm Amazon attachments',
    });
    await expect(confirmation).toContainText('Total transactions: 1');
    await pauseForVideo();
    await confirmation
      .getByRole('button', { name: 'Confirm attachments' })
      .click();
    await expect(page.getByText('1 transactions updated.')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { data } = await window.$query(
            window
              .$q('transactions')
              .filter({
                notes: { $like: 'Synthetic Amazon demo transaction%' },
              })
              .select(['notes']),
          );
          return data[0]?.notes;
        }),
      )
      .toContain('Synthetic kettle');
    await pauseForVideo();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    const notesCell = account.transactionTableRow
      .filter({ hasText: 'Amazon Mktpl*DEMO' })
      .getByTestId('notes');
    await expect(notesCell).toContainText('Synthetic kettle');
    await notesCell.hover();
    await expect(page.getByRole('tooltip')).toContainText('Synthetic kettle');
    await pauseForVideo();
    await notesCell.click();
    await expect(notesCell.getByRole('combobox')).toHaveValue(
      /Synthetic kettle/,
    );
    await pauseForVideo();
  } finally {
    await context.close();
  }
});
