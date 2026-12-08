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
  if (process.env.FIN121_CAPTURE_BASELINE) {
    await page.screenshot({ path: testInfo.outputPath('before.png') });
  }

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
  await chooseCategories(page, breakdown, ['Food']);
  await chooseCategories(page, trends, ['Food', 'General']);
  await chooseMonth(breakdown.getByLabel('Month', { exact: true }), '2016-11');
  await chooseMonth(trends.getByLabel('From month'), '2016-11');
  const foodTrend = trends.getByRole('region', { name: 'Food', exact: true });
  await expect(foodTrend.locator('dt')).toHaveCount(3);
  await chooseMonth(trends.getByLabel('To month'), '2016-12');

  await breakdown.getByText('Exact amounts', { exact: true }).click();
  await expect(breakdown.getByText('75.00', { exact: true })).toBeVisible();
  await foodTrend.getByText('Exact amounts', { exact: true }).click();
  await expect(foodTrend.getByText('-10.00', { exact: true })).toBeVisible();
  await expect(foodTrend.locator('dt')).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath('after.png') });
  const generalTrend = trends.getByRole('region', {
    name: 'General',
    exact: true,
  });
  await generalTrend.getByText('Exact amounts', { exact: true }).click();
  await expect(generalTrend.getByText('38.00', { exact: true })).toBeVisible();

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
  await expect(
    trends.getByRole('region', { name: 'Food', exact: true }),
  ).toBeVisible();
});
