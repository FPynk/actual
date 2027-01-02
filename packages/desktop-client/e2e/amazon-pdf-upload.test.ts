import path from 'node:path';

import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

import { addE2EInitScripts, expect, test } from './fixtures';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

test('reviews and attaches synthetic PDF page-break text with undo', async ({
  browser,
}) => {
  test.setTimeout(120_000);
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
  const providerRequests: string[] = [];
  await page.route('**/finance/categorize', async route => {
    providerRequests.push(route.request().url());
    await route.abort();
  });
  const pause = async () => {
    if (video) await page.waitForTimeout(1800);
  };
  try {
    await page.goto('/');
    await new ConfigurationPage(page).createTestFile();
    await page.evaluate(async () => {
      const account = (await window.$send('accounts-get')).find(
        row => row.name === 'Bank of America',
      );
      if (!account) throw new Error('Missing synthetic account');
      const payee = await window.$send('payee-create', {
        name: 'Amazon Mktpl*PDFDEMO',
      });
      await window.$send('transactions-batch-update', {
        added: [
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2000-02-26',
            payee,
            amount: -1400,
            notes: 'Synthetic PDF demo',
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
      .fill('Synthetic PDF demo');
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await expect(
      page.getByRole('heading', { name: 'Choose Amazon order history PDFs' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Order history PDFs' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await pause();
    await page.getByLabel('Currency of these orders').selectOption('USD');
    await page
      .getByLabel('Amazon order history PDFs')
      .setInputFiles(
        path.join(
          process.cwd(),
          'src/components/accounts/__fixtures__/synthetic-amazon-wrapped-title.pdf',
        ),
      );
    await expect(page.getByText(/orders ready/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await page.getByRole('button', { name: 'Keep reviewing' }).click();
    await expect(page.getByText(/orders ready/)).toBeVisible();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    await pause();
    await page.getByRole('button', { name: 'Keep files' }).click();
    await expect(page.getByText(/orders ready/)).toBeVisible();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    await page.getByRole('button', { name: 'Discard and switch' }).click();
    await expect(
      page.getByRole('button', { name: 'Choose Amazon ZIP' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Amazon export ZIP' }),
    ).toHaveAttribute('aria-pressed', 'true');
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity\nsynthetic-1,USD,Synthetic purchase,14.00,2000-02-26,2000-02-26,Closed,1',
      ),
    );
    await page.getByLabel('Amazon export ZIP').setInputFiles({
      name: 'synthetic.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await (await writer.close()).arrayBuffer()),
    });
    await expect(page.getByText('synthetic.zip')).toBeVisible();
    await page.getByRole('button', { name: 'Order history PDFs' }).click();
    await page.getByRole('button', { name: 'Keep files' }).click();
    await expect(page.getByText('synthetic.zip')).toBeVisible();
    const zipCurrency = page.getByLabel(
      'Currency of the transactions in this budget',
    );
    if (await zipCurrency.isVisible()) await zipCurrency.selectOption('USD');
    await page.getByRole('button', { name: 'Find matches' }).click();
    await expect(
      page.getByRole('region', { name: 'Amazon match results' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Back to upload' }).click();
    await page.getByRole('button', { name: 'Keep reviewing' }).click();
    await expect(
      page.getByRole('region', { name: 'Amazon match results' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Order history PDFs' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Order history PDFs' }).click();
    await page.getByRole('button', { name: 'Keep files' }).click();
    await expect(
      page.getByRole('region', { name: 'Amazon match results' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Order history PDFs' }).click();
    await page.getByRole('button', { name: 'Discard and switch' }).click();
    await expect(page.getByLabel('Currency of these orders')).toHaveValue('');
    await expect(
      page.getByText('synthetic-amazon-wrapped-title.pdf'),
    ).toHaveCount(0);
    await page.getByLabel('Currency of these orders').selectOption('USD');
    await page
      .getByLabel('Amazon order history PDFs')
      .setInputFiles(
        path.join(
          process.cwd(),
          'src/components/accounts/__fixtures__/synthetic-amazon-wrapped-title.pdf',
        ),
      );
    await expect(page.getByText(/orders ready/)).toBeVisible();
    await pause();
    await page.getByRole('button', { name: 'Find matches' }).click();
    await expect(page.getByText('Item 04 Variant')).toBeVisible();
    await expect(
      page.getByText('Order history PDFs · USD', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText('Transactions in scope: 1', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/available orders have no suggested transaction/),
    ).toBeVisible();
    await expect(page.getByText('continuation Variant')).toBeVisible();
    await page.getByRole('button', { name: 'Attach selected (1)' }).click();
    const selectionPreview = page.getByRole('dialog', {
      name: 'Confirm Amazon attachments',
    });
    await expect(selectionPreview).toContainText('Total transactions: 1');
    await pause();
    const readNotes = async () =>
      page.evaluate(async () => {
        const { data } = await window.$query(
          window
            .$q('transactions')
            .filter({ notes: { $like: 'Synthetic PDF demo%' } })
            .select(['notes']),
        );
        return data[0]?.notes;
      });
    expect(await readNotes()).toBe('Synthetic PDF demo');
    await selectionPreview
      .getByRole('button', { name: 'Confirm attachments' })
      .click();
    await expect(page.getByText('1 transactions updated.')).toBeVisible();
    const notes = await readNotes();
    expect(notes).toContain('Source: Order history PDF');
    expect(notes).toContain('Item 04 Variant');
    expect(notes).toContain('continuation Variant');
    await pause();
    expect(providerRequests).toHaveLength(0);
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await expect(
      page.getByRole('button', { name: 'Order history PDFs' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    const upgrade = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await upgrade.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity\n000-0000000-0000004,USD,Synthetic upgraded item,14.00,2000-02-26,2000-02-26,Closed,1',
      ),
    );
    await upgrade.add(
      'Your Returns & Refunds/Refund Details.csv',
      new TextReader(
        'Order ID,Currency,Refund Amount,Refund Date,Payment Status\n',
      ),
    );
    await upgrade.add(
      'Additional Data/Your Orders.Returns.1/Your Orders.Returns.1.csv',
      new TextReader(
        'Order ID,Currency Code,Refund Amount,Refund Destination\n',
      ),
    );
    await page.getByLabel('Amazon export ZIP').setInputFiles({
      name: 'synthetic-upgrade.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await (await upgrade.close()).arrayBuffer()),
    });
    await expect(page.getByText('✓ Found', { exact: true })).toHaveCount(3);
    const upgradeCurrency = page.getByLabel(
      'Currency of the transactions in this budget',
    );
    if (await upgradeCurrency.isVisible())
      await upgradeCurrency.selectOption('USD');
    await page.getByRole('button', { name: 'Find matches' }).click();
    await page.getByRole('button', { name: 'Previously attached 1' }).click();
    await page.getByRole('button', { name: 'Compare Amazon details' }).click();
    await pause();
    await page.getByRole('button', { name: 'Replace Amazon details' }).click();
    await page.getByRole('button', { name: 'Attach selected (1)' }).click();
    await page
      .getByRole('dialog', { name: 'Confirm Amazon attachments' })
      .getByRole('button', { name: 'Confirm attachments' })
      .click();
    await expect(page.getByText('1 transactions updated.')).toBeVisible();
    expect(await readNotes()).toContain('Synthetic upgraded item');
    expect(providerRequests).toHaveLength(0);
    await pause();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(readNotes).toBe(notes);
    await pause();
  } finally {
    await context.close();
  }
});

test('shows one return action when no transactions are eligible', async ({
  browser,
}) => {
  const page = await browser.newPage();
  await page.goto('/');
  await new ConfigurationPage(page).createTestFile();
  await page.evaluate(async () => {
    const account = (await window.$send('accounts-get')).find(
      row => row.name === 'Bank of America',
    );
    if (!account) throw new Error('Missing synthetic account');
    const payee = await window.$send('payee-create', {
      name: 'Synthetic non Amazon merchant',
    });
    await window.$send('transactions-batch-update', {
      added: [
        {
          id: crypto.randomUUID(),
          account: account.id,
          date: '2000-02-26',
          payee,
          amount: -1400,
          notes: 'Synthetic non-Amazon scope',
        },
      ],
    });
  });
  const account = await new Navigation(page).goToAccountPage('Bank of America');
  await account.waitFor();
  await page
    .getByPlaceholder('Search', { exact: true })
    .fill('Synthetic non-Amazon scope');
  await page.getByRole('button', { name: 'Amazon Review' }).click();
  await page.getByLabel('Currency of these orders').selectOption('USD');
  await page
    .getByLabel('Amazon order history PDFs')
    .setInputFiles(
      path.join(
        process.cwd(),
        'src/components/accounts/__fixtures__/synthetic-amazon-wrapped-title.pdf',
      ),
    );
  await expect(
    page.getByRole('button', { name: 'Find matches' }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Find matches' }).click();
  await expect(
    page.getByText('No eligible Amazon transactions were found in this scope.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Back to upload' }),
  ).toHaveCount(1);
  await page.close();
});
