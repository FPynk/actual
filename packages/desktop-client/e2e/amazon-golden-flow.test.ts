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
  const providerRequests: Array<{
    candidates: Array<{ candidate_id: string; notes?: string }>;
    categories: Array<{ category_id: string }>;
  }> = [];
  await page.route('**/finance/categorize', async route => {
    const request = route.request().postDataJSON();
    providerRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'ok',
        data: {
          proposals: request.candidates.map(
            (candidate: { candidate_id: string }) => ({
              candidate_id: candidate.candidate_id,
              category_id: request.categories[0].category_id,
              confidence: 'high',
              explanation: 'Synthetic suggestion based on purchase details.',
            }),
          ),
          usage: null,
        },
      }),
    });
  });
  const pauseForVideo = async () => {
    if (video) await page.waitForTimeout(1800);
  };

  try {
    await page.goto('/');
    await new ConfigurationPage(page).createTestFile();
    await page.evaluate(async () => {
      const categories = await window.$send('get-categories');
      const category = categories.list.find(item => item.name === 'Food');
      if (!category) throw new Error('Missing synthetic demo category');
      const settings = JSON.stringify({
        categoryGuidance: {},
        categoryIds: [category.id],
        masterPrompt: 'Choose the most suitable category.',
        model: 'gpt-4.1-mini',
      });
      await window.$send('set-server-url', {
        url: new URL('/', window.location.href).origin,
        validate: false,
      });
      await window.$send('subscribe-set-token', { token: 'synthetic-token' });
      await window.$send('save-prefs', { cloudFileId: 'synthetic-file-id' });
      await window.$send('preferences/save', {
        id: 'finance.openai-categorization',
        value: settings,
      });
      window.__actionsForMenu.mergeSyncedPrefs({
        'finance.openai-categorization': settings,
      });
    });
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
          '112-1234567-1234567,USD,Synthetic coffee,30.86,2026-11-30,2026-11-30,Closed,1',
          '112-1234567-1234567,USD,Synthetic pantry snacks,12.98,2026-11-30,2026-12-01,Closed,1',
          '112-1234567-1234567,USD,Synthetic cereal,9.27,2026-11-30,2026-12-01,Closed,1',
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
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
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
    await expect(results.getByText('Synthetic coffee')).toBeVisible();
    await expect(results.getByText('Synthetic pantry snacks')).toBeVisible();
    await expect(results.getByText('Synthetic cereal')).toBeVisible();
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
    expect(providerRequests).toHaveLength(0);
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
      .toContain('Synthetic coffee');
    await pauseForVideo();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    const notesCell = account.transactionTableRow
      .filter({ hasText: 'Amazon Mktpl*DEMO' })
      .getByTestId('notes');
    await expect(notesCell).toContainText('Synthetic coffee');
    await notesCell.hover();
    await expect(page.getByRole('tooltip')).toContainText('Synthetic coffee');
    await pauseForVideo();
    await notesCell.click();
    await expect(notesCell.getByRole('combobox')).toHaveValue(
      /Synthetic coffee/,
    );
    await pauseForVideo();
    await page.keyboard.press('Escape');
    const readTransaction = () =>
      page.evaluate(async () => {
        const { data } = await window.$query(
          window
            .$q('transactions')
            .filter({ notes: { $like: 'Synthetic Amazon demo transaction%' } })
            .select(['id', 'notes', 'category', 'amount']),
        );
        return data[0];
      });
    const beforeCategorization = await readTransaction();
    await page.getByRole('button', { name: 'Auto-categorize' }).click();
    await expect(
      page.getByText(/Transaction notes, including personal text/),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Review eligible transactions' })
      .click();
    expect(providerRequests).toHaveLength(0);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(providerRequests).toHaveLength(0);
    expect(await readTransaction()).toEqual(beforeCategorization);
    await page.getByRole('button', { name: 'Auto-categorize' }).click();
    await page
      .getByRole('button', { name: 'Review eligible transactions' })
      .click();
    await page
      .getByRole('checkbox', {
        name: 'I understand and want to generate suggestions for this run',
      })
      .check();
    await pauseForVideo();
    await page.getByRole('button', { name: 'Generate suggestions' }).click();
    await expect(page.getByText('1 suggestions selected.')).toBeVisible();
    expect(providerRequests).toHaveLength(1);
    expect(providerRequests[0].candidates[0].notes).toContain(
      'Synthetic coffee',
    );
    expect(JSON.stringify(providerRequests[0])).not.toContain(
      'synthetic-amazon-export.zip',
    );
    expect(JSON.stringify(providerRequests[0])).not.toContain(
      'Order ID,Currency,Product Name',
    );
    expect(await readTransaction()).toEqual(beforeCategorization);
    await pauseForVideo();
    await page.getByRole('button', { name: 'Apply 1 categories' }).click();
    await expect(
      page.getByRole('button', { name: 'Undo batch' }),
    ).toBeVisible();
    const categorized = await readTransaction();
    expect(categorized?.category).toBe(
      providerRequests[0].categories[0].category_id,
    );
    expect(categorized?.notes).toBe(beforeCategorization?.notes);
    expect(categorized?.amount).toBe(beforeCategorization?.amount);
    await page.getByRole('button', { name: 'Undo batch' }).click();
    await expect.poll(readTransaction).toEqual(beforeCategorization);
    await pauseForVideo();
  } finally {
    await context.close();
  }
});
