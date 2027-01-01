import type { Locator, Page } from '@playwright/test';

import { addE2EInitScripts, expect, test } from './fixtures';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

test.use({ hasTouch: true });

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
  test.setTimeout(120_000);
  if (!process.env.VRT) await addE2EInitScripts(page);
  await page.goto('/');
  await new ConfigurationPage(page).startFresh();
  if (!process.env.VRT && process.env.E2E_STORAGE_BACKEND === 'legacy') {
    const backend = await page.evaluate(
      async () => (await window.$send('storage-info')).backend,
    );
    expect(backend).toBe('legacy');
  }
  const navigation = new Navigation(page);
  const extraCategories = ['Travel', 'Clothing', 'Repairs'];
  await page.evaluate(async names => {
    const { $send, __TANSTACK_QUERY_CLIENT__ } = window as Window & {
      $send: (type: string, args: unknown) => Promise<string>;
      __TANSTACK_QUERY_CLIENT__: {
        invalidateQueries: (options: { queryKey: string[] }) => Promise<void>;
      };
    };
    const groupId = await $send('category-group-create', {
      name: 'Synthetic expenses',
    });
    for (const name of names) {
      await $send('category-create', { name, groupId });
    }
    await __TANSTACK_QUERY_CLIENT__.invalidateQueries({
      queryKey: ['categories', 'lists'],
    });
  }, extraCategories);
  const account = await navigation.createAccount({
    name: 'Test Checking',
    balance: 0,
  });
  await page.evaluate(async () => {
    const account = (await window.$send('accounts-get')).find(
      row => row.name === 'Test Checking',
    );
    if (!account) throw new Error('Missing synthetic test account');
    const categories = (await window.$send('get-categories')).list;
    const entries = [
      { date: '2016-11-03', amount: -10000, category: 'Food' },
      { date: '2016-11-05', amount: 2500, category: 'Food' },
      { date: '2016-11-06', amount: -6000, category: 'General' },
      { date: '2016-12-09', amount: 1000, category: 'Food' },
      { date: '2016-11-12', amount: -750, category: 'Bills (Flexible)' },
      { date: '2016-11-12', amount: -1330, category: 'Travel' },
      { date: '2016-11-12', amount: -1550, category: 'Clothing' },
      { date: '2016-11-12', amount: 475, category: 'Repairs' },
      { date: '2016-11-14', amount: -20000 },
    ];
    await window.$send('transactions-batch-update', {
      added: entries.map(entry => {
        const category = categories.find(item => item.name === entry.category);
        if (entry.category && !category) {
          throw new Error(`Missing synthetic category: ${entry.category}`);
        }
        return {
          id: crypto.randomUUID(),
          account: account.id,
          date: entry.date,
          amount: entry.amount,
          category: category?.id,
        };
      }),
    });
  });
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
  const trendCategories = [
    'Food',
    'General',
    'Bills',
    'Bills (Flexible)',
    'Savings',
    ...extraCategories,
  ];
  await chooseCategories(page, trends, trendCategories);
  await chooseMonth(breakdown.getByLabel('Month', { exact: true }), '2016-11');
  await expect(breakdown.locator('.recharts-pie-sector')).toHaveCount(2);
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
  await chooseMonth(trends.getByLabel('From month'), '2016-11');
  await chooseMonth(trends.getByLabel('To month'), '2016-12');
  const firstSegment = trends.locator('.recharts-bar-rectangle path').first();
  const popup = page.getByRole('dialog', { name: /Spending breakdown.*16/i });
  await firstSegment.hover();
  await expect(trends.locator('.recharts-tooltip-wrapper')).toContainText(
    '...',
  );
  await expect(popup).toBeHidden();
  if (process.env.FIN123_CAPTURE_BASELINE) {
    await trends.screenshot({ path: testInfo.outputPath('before.png') });
  }
  await firstSegment.click();
  await expect(popup).toBeVisible({ timeout: 3000 });
  // Leave the dialog idle past its delayed focus adjustment.
  await page.waitForTimeout(800);
  await expect(popup).toHaveAccessibleName('Spending breakdown: Nov 16');
  await expect(popup.locator('dt')).toHaveCount(8);
  for (const amount of [
    '75.00',
    '98.00',
    '10.00',
    '7.50',
    '13.30',
    '15.50',
    '-4.75',
    '214.55',
  ]) {
    await expect(popup.getByText(amount, { exact: true })).toBeVisible();
  }
  await expect(popup.getByText('Savings', { exact: true })).toHaveCount(0);
  await expect(trends.getByText('Exact amounts', { exact: true })).toHaveCount(
    0,
  );
  await popup.getByText('Net total').hover();
  await expect(popup).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('after.png') });

  await page.setViewportSize({ width: 1280, height: 510 });
  await firstSegment.click();
  const categoryAmounts = popup.getByRole('region', {
    name: 'Category amounts',
  });
  await categoryAmounts.hover();
  await page.mouse.wheel(0, 200);
  await expect
    .poll(() => categoryAmounts.evaluate(el => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(popup).toBeVisible();
  const clearanceFromScrollbar = await categoryAmounts.evaluate(el => {
    const contentRight = el.getBoundingClientRect().left + el.clientWidth;
    return Math.min(
      ...Array.from(
        el.querySelectorAll('dd'),
        amount => contentRight - amount.getBoundingClientRect().right,
      ),
    );
  });
  expect(clearanceFromScrollbar).toBeGreaterThanOrEqual(15);
  await categoryAmounts.press('Home');
  await expect.poll(() => categoryAmounts.evaluate(el => el.scrollTop)).toBe(0);
  await categoryAmounts.press('End');
  await expect
    .poll(() =>
      categoryAmounts.evaluate(
        el => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    )
    .toBeLessThan(1);
  const decemberBar = trends.getByRole('button', {
    name: 'View Dec 16 spending breakdown',
  });
  await decemberBar.click();
  await expect(popup).toHaveAccessibleName('Spending breakdown: Dec 16');
  await expect(popup.locator('dt')).toHaveText(['Food', 'Net total']);
  await expect(popup.locator('dd')).toHaveText(['-10.00', '-10.00']);
  expect(
    await categoryAmounts.evaluate(el => el.scrollHeight <= el.clientHeight),
  ).toBe(true);
  await expect.poll(() => categoryAmounts.evaluate(el => el.scrollTop)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();

  const novemberBar = trends.getByRole('button', {
    name: 'View Nov 16 spending breakdown',
  });
  await novemberBar.focus();
  await page.keyboard.press('Space');
  await expect(popup).toHaveAccessibleName('Spending breakdown: Nov 16');
  await page.keyboard.press('Escape');
  await expect(novemberBar).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(popup).toHaveAccessibleName('Spending breakdown: Nov 16');
  await popup.getByRole('button', { name: 'Close' }).click();
  await expect(popup).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  await novemberBar.click();
  await trends.getByText('Category Spending Trends', { exact: true }).click();
  await expect(popup).toBeHidden();
  await novemberBar.click();
  await chooseCategories(page, trends, ['Food', 'General']);
  await expect(popup).toBeHidden();

  await page.getByRole('button', { name: 'Enable privacy mode' }).click();
  await expect(novemberBar).toHaveCount(0);
  await firstSegment.click();
  await expect(popup).toBeHidden();
  await page.getByRole('button', { name: 'Disable privacy mode' }).click();

  const breakdownMonth = breakdown.getByLabel('Month', { exact: true });
  await chooseMonth(breakdownMonth, '');
  await expect(breakdownMonth).toHaveValue('2016-11', { timeout: 2500 });
  await chooseMonth(breakdownMonth, '2017-02');
  await expect(breakdownMonth).toHaveValue('2016-11', { timeout: 2500 });
  await expect(breakdown.getByText('75.00', { exact: true })).toBeVisible();
  const stackColors = await trends
    .locator('.recharts-bar-rectangle path')
    .evaluateAll(segments =>
      segments.map(segment => segment.getAttribute('fill')),
    );
  expect(new Set(stackColors).size).toBe(2);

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
  // Scroll the card before targeting the bar, which can remount as it resizes.
  await trends.scrollIntoViewIfNeeded();
  await expect(novemberBar).toBeInViewport();
  await page.evaluate(
    () =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const tapTarget = await novemberBar.boundingBox();
  if (!tapTarget) throw new Error('November bar is not visible for tapping');
  await page.touchscreen.tap(
    tapTarget.x + tapTarget.width / 2,
    tapTarget.y + tapTarget.height / 2,
  );
  await expect(popup).toBeVisible();
  const narrowPopup = await popup.boundingBox();
  expect(narrowPopup?.x).toBeGreaterThanOrEqual(0);
  expect(
    (narrowPopup?.x ?? 0) + (narrowPopup?.width ?? Infinity),
  ).toBeLessThanOrEqual(360);
  expect(
    await categoryAmounts.evaluate(el => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await popup.getByRole('button', { name: 'Close' }).click();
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
  await reports.waitToLoad();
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
