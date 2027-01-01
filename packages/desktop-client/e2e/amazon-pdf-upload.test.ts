import path from 'node:path';

import { addE2EInitScripts, expect, test } from './fixtures';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

test('stages a synthetic PDF and reviews its page-break text without saving', async ({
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
    await pause();
    await page.getByRole('button', { name: 'Find matches' }).click();
    await expect(page.getByText('Item 04 Variant')).toBeVisible();
    await expect(page.getByText('continuation Variant')).toBeVisible();
    await expect(
      page.getByText(/Attachment saving is not available yet/),
    ).toBeVisible();
    await pause();
  } finally {
    await context.close();
  }
});
