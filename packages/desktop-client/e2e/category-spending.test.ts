import type { Locator, Page } from '@playwright/test';

import { expect, test } from './fixtures';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

async function chooseCategories(page: Page, widget: Locator, names: string[]) {
  await widget.getByRole('button', { name: 'Choose categories' }).click();
  const categories = page.getByRole('dialog', { name: 'Choose categories' });
  await categories.getByRole('button', { name: 'Unselect All' }).click();
  for (const name of names) {
    await categories.getByRole('checkbox', { name, exact: true }).check();
  }
  await categories.getByRole('button', { name: 'Done' }).click();
}

async function chooseMonth(input: Locator, month: string) {
  await input.fill(month);
  await input.blur();
}

test('adds independent spending views to the dashboard and saves their filters', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await new ConfigurationPage(page).startFresh();
  const navigation = new Navigation(page);
  const account = await navigation.createAccount({
    name: 'Test Checking',
    balance: 0,
  });
  for (const entry of [
    { date: '11/03/2016', debit: '100.00', category: 'Food' },
    { date: '11/05/2016', credit: '25.00', category: 'Food' },
    { date: '11/06/2016', debit: '60.00', category: 'General' },
    { date: '12/09/2016', credit: '10.00', category: 'Food' },
    { date: '11/14/2016', debit: '200.00', payee: 'Uncategorized Shop' },
  ]) {
    await account.createSingleTransaction({
      payee: 'Synthetic Shop',
      ...entry,
    });
  }
  await account.createSplitTransaction([
    { date: '11/11/2016', debit: '48.00', payee: 'Synthetic Split' },
    { debit: '38.00', category: 'General' },
    { debit: '10.00', category: 'Bills' },
  ]);
  const reports = await navigation.goToReportsPage();
  await reports.waitToLoad();

  const breakdownName = 'Monthly Spending Breakdown';
  const trendsName = 'Category Spending Trends';
  const gridItems = reports.pageContent.locator('.react-grid-item');
  const initialWidgetCount = await gridItems.count();
  await reports.addWidget(breakdownName);
  await reports.addWidget(trendsName);
  await expect(gridItems).toHaveCount(initialWidgetCount + 2);
  await gridItems.last().scrollIntoViewIfNeeded();
  await gridItems.nth(initialWidgetCount).scrollIntoViewIfNeeded();

  const breakdown = page.getByRole('region', { name: breakdownName });
  const trends = page.getByRole('region', { name: trendsName });
  await expect(trends.getByText(/month to date/i)).toBeVisible();
  await chooseCategories(page, breakdown, ['Food', 'General', 'Savings']);
  await chooseCategories(page, trends, ['Food', 'General']);
  await chooseMonth(breakdown.getByLabel('Month', { exact: true }), '2016-11');
  await expect(breakdown.locator('.recharts-pie-sector')).toHaveCount(2);
  if (process.env.FIN122_CAPTURE_BASELINE) {
    await breakdown.screenshot({ path: testInfo.outputPath('before.png') });
  }
  await expect(breakdown.getByText('75.00', { exact: true })).toBeVisible({
    timeout: 2500,
  });
  const amounts = breakdown.getByLabel('Exact amounts');
  await expect(amounts.locator('dt')).toHaveText([
    'General',
    'Food',
    'Savings',
  ]);
  await expect(amounts.locator('dd')).toHaveText(['98.00', '75.00', '0.00']);
  const pie = breakdown.locator('.recharts-wrapper');
  const listBox = await amounts.boundingBox();
  const pieBox = await pie.boundingBox();
  expect(listBox?.x ?? Infinity).toBeLessThan(pieBox?.x ?? -Infinity);
  const sliceColors = await breakdown
    .locator('.recharts-pie-sector path')
    .evaluateAll(slices => slices.map(slice => getComputedStyle(slice).fill));
  expect(new Set(sliceColors).size).toBe(2);
  const swatchColors = await amounts
    .locator('dt [aria-hidden]')
    .evaluateAll(swatches =>
      swatches.map(swatch => getComputedStyle(swatch).backgroundColor),
    );
  expect(sliceColors).toEqual(swatchColors.slice(0, 2));
  await expect(trends.locator('.recharts-wrapper')).toHaveCount(1);
  await expect(trends.locator('.recharts-bar')).toHaveCount(2);
  await chooseMonth(trends.getByLabel('From month'), '2016-11');
  await trends.getByText('Exact amounts', { exact: true }).click();
  await expect(trends.getByRole('row')).toHaveCount(4);
  await chooseMonth(trends.getByLabel('To month'), '2016-12');
  await expect(trends.locator('tbody tr')).toHaveCount(2);
  await trends.getByText('Exact amounts', { exact: true }).click();

  const breakdownMonth = breakdown.getByLabel('Month', { exact: true });
  await chooseMonth(breakdownMonth, '');
  await expect(breakdownMonth).toHaveValue('2016-11', { timeout: 2500 });
  await chooseMonth(breakdownMonth, '2017-02');
  await expect(breakdownMonth).toHaveValue('2016-11', { timeout: 2500 });
  await expect(breakdown.getByText('75.00', { exact: true })).toBeVisible();
  await expect(trends.getByRole('row')).toHaveCount(3);
  const december = trends.getByRole('row', { name: /Dec 16/ });
  await expect(december.getByText('-10.00', { exact: true })).toBeVisible();
  const november = trends.getByRole('row', { name: /Nov 16/ });
  await expect(november.getByText('98.00', { exact: true })).toBeVisible();
  const stackColors = await trends
    .locator('.recharts-bar-rectangle path')
    .evaluateAll(segments =>
      segments.map(segment => segment.getAttribute('fill')),
    );
  expect(new Set(stackColors).size).toBe(2);
  await breakdown.screenshot({ path: testInfo.outputPath('after.png') });

  await page.setViewportSize({ width: 360, height: 800 });
  await expect
    .poll(async () => {
      const narrowList = await amounts.boundingBox();
      const narrowPie = await pie.boundingBox();
      return (
        narrowList !== null &&
        narrowPie !== null &&
        narrowPie.y >= narrowList.y + narrowList.height
      );
    })
    .toBe(true);
  await breakdown.screenshot({ path: testInfo.outputPath('narrow.png') });
  await page.setViewportSize({ width: 1280, height: 720 });

  await chooseMonth(breakdownMonth, '2016-12');
  await expect(amounts.locator('dd')).toHaveText(['0.00', '0.00', '-10.00']);
  await expect(breakdown.locator('.recharts-pie-sector')).toHaveCount(0);
  await chooseMonth(breakdownMonth, '2016-11');
  await expect(amounts.locator('dd')).toHaveText(['98.00', '75.00', '0.00']);

  await chooseCategories(page, breakdown, []);
  await expect(
    breakdown.getByText('Choose at least one category.'),
  ).toBeVisible();
  await expect(trends.getByText('Choose at least one category.')).toHaveCount(
    0,
  );

  await page.reload();
  await expect(gridItems).toHaveCount(initialWidgetCount + 2);
  await gridItems.last().scrollIntoViewIfNeeded();
  await gridItems.nth(initialWidgetCount).scrollIntoViewIfNeeded();
  await expect(breakdown.getByLabel('Month', { exact: true })).toHaveValue(
    '2016-11',
  );
  await expect(trends.getByLabel('From month')).toHaveValue('2016-11');
  await expect(trends.getByLabel('To month')).toHaveValue('2016-12');
  await expect(
    breakdown.getByText('Choose at least one category.'),
  ).toBeVisible();
  await expect(trends.locator('.recharts-bar')).toHaveCount(2);
});
