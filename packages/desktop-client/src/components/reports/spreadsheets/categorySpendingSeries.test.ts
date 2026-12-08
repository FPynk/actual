import { describe, expect, it } from 'vitest';

import {
  buildCategorySpendingSeries,
  getCategorySpendingColors,
  resolveCategorySpendingMonths,
} from './categorySpendingSeries';

describe('category spending', () => {
  it('gives sparse displayed categories different colors and shades the palette for larger selections', () => {
    const palette = ['teal', 'orange', 'blue'];
    const categoryIds = Array.from(
      { length: 20 },
      (_, index) => `category-${index}`,
    );
    expect(
      getCategorySpendingColors([categoryIds[0], categoryIds[9]], palette),
    ).toEqual(['teal', 'orange']);
    const manyColors = getCategorySpendingColors(categoryIds, palette);
    expect(new Set(manyColors).size).toBe(20);
  });

  it('nets refunds on their posted dates and excludes non-spending rows', () => {
    const groceryPurchase = {
      category: 'groceries',
      date: '2026-01-03',
      amount: -10000,
      isParent: false,
      transferAccount: null,
      accountOffBudget: false,
    };

    expect(
      buildCategorySpendingSeries(
        ['2026-01', '2026-02', '2026-03'],
        ['groceries', 'dining'],
        [
          groceryPurchase,
          { ...groceryPurchase, amount: 2500 },
          { ...groceryPurchase, date: '2026-02-09', amount: 1000 },
          { ...groceryPurchase, category: 'dining', amount: -3800 },
          { ...groceryPurchase, category: 'dining', isParent: true },
          { ...groceryPurchase, category: null },
          { ...groceryPurchase, transferAccount: 'checking' },
          { ...groceryPurchase, accountOffBudget: true },
          { ...groceryPurchase, date: '2025-12-30' },
        ],
      ),
    ).toEqual([
      { categoryId: 'groceries', amounts: [7500, -1000, 0] },
      { categoryId: 'dining', amounts: [3800, 0, 0] },
    ]);
  });

  it('resolves a rolling year, an explicit shorter range, and a single month', () => {
    const current = '2026-12';
    const defaults = resolveCategorySpendingMonths({ kind: 'trends' }, current);
    expect(defaults).toHaveLength(12);
    expect(defaults.at(0)).toBe('2026-01');
    expect(defaults.at(-1)).toBe(current);
    expect(
      resolveCategorySpendingMonths(
        { kind: 'trends', startMonth: '2026-02', endMonth: '2026-04' },
        current,
      ),
    ).toEqual(['2026-02', '2026-03', '2026-04']);
    expect(
      resolveCategorySpendingMonths(
        { kind: 'breakdown', endMonth: '2026-05' },
        current,
      ),
    ).toEqual(['2026-05']);
    expect(
      resolveCategorySpendingMonths(
        { kind: 'trends', startMonth: '2026-04', endMonth: '2026-02' },
        current,
      ),
    ).toEqual(['2026-02']);
  });
});
