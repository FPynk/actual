import { addMonths, rangeInclusive } from '@actual-app/core/shared/months';
import type { CategorySpendingSettings } from '@actual-app/core/types/models';

export type CategorySpendingRow = {
  date: string;
  amount: number;
  category: string | null;
  isParent: boolean;
  transferAccount: string | null;
  accountOffBudget: boolean;
};

export function getCategorySpendingColors(
  displayedCategoryIds: readonly string[],
  palette: readonly string[],
) {
  return displayedCategoryIds.map((_, index) => {
    const color = palette[index % palette.length];
    const round = Math.floor(index / palette.length);
    if (round === 0 || palette.length < 2) {
      return color;
    }
    const accent =
      palette[
        (index + 1 + ((round - 1) % (palette.length - 1))) % palette.length
      ];
    return `color-mix(in srgb, ${color} ${100 - 40 / round}%, ${accent})`;
  });
}

export function resolveCategorySpendingMonths(
  settings: CategorySpendingSettings,
  currentMonth: string,
) {
  const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
  const endMonth =
    settings.endMonth &&
    monthPattern.test(settings.endMonth) &&
    settings.endMonth <= currentMonth
      ? settings.endMonth
      : currentMonth;
  if (settings.kind === 'breakdown') {
    return [endMonth];
  }

  const earliestMonth = addMonths(endMonth, -11);
  const startMonth =
    settings.startMonth && monthPattern.test(settings.startMonth)
      ? settings.startMonth
      : earliestMonth;
  return rangeInclusive(
    startMonth > endMonth
      ? endMonth
      : startMonth < earliestMonth
        ? earliestMonth
        : startMonth,
    endMonth,
  );
}

export function buildCategorySpendingSeries(
  months: readonly string[],
  categoryIds: readonly string[],
  rows: readonly CategorySpendingRow[],
) {
  const monthIndexes = new Map(months.map((month, index) => [month, index]));
  const totalsByCategory = new Map(
    categoryIds.map(id => [id, months.map(() => 0)]),
  );
  for (const row of rows) {
    if (
      !row.category ||
      row.isParent ||
      row.transferAccount ||
      row.accountOffBudget
    ) {
      continue;
    }
    const totals = totalsByCategory.get(row.category);
    const index = monthIndexes.get(row.date.slice(0, 7));
    if (totals && index !== undefined) {
      totals[index] -= row.amount;
    }
  }
  return Array.from(totalsByCategory, ([categoryId, amounts]) => ({
    categoryId,
    amounts,
  }));
}
