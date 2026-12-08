import { Trans } from 'react-i18next';

import { View } from '@actual-app/components/view';
import type { DataEntity } from '@actual-app/core/types/models';

import { FinancialText } from '#components/FinancialText';
import { PrivacyFilter } from '#components/PrivacyFilter';
import { DonutGraph } from '#components/reports/graphs/DonutGraph';
import { StackedBarGraph } from '#components/reports/graphs/StackedBarGraph';
import { useFormat } from '#hooks/useFormat';
import { usePrivacyMode } from '#hooks/usePrivacyMode';

type SpendingCategory = {
  id: string;
  name: string;
  color: string;
  amounts: number[];
};

const emptyTotals = {
  totalAssets: 0,
  totalDebts: 0,
  netAssets: 0,
  netDebts: 0,
  totalTotals: 0,
  totalBudgeted: 0,
};

function categoryDataKey(id: string) {
  return `category:${id}`;
}

function spendingLegend(categories: SpendingCategory[]) {
  return categories.map(({ id, name, color }) => ({
    id,
    name,
    color,
    dataKey: categoryDataKey(id),
  }));
}

export function NetSpendingPie({
  categories,
}: {
  categories: SpendingCategory[];
}) {
  const positiveCategories = categories.filter(
    category => category.amounts[0] > 0,
  );
  const hasNetCredits = categories.some(category => category.amounts[0] < 0);
  const data: DataEntity = {
    ...emptyTotals,
    intervalData: [],
    data: positiveCategories.map(({ id, name, amounts }) => ({
      ...emptyTotals,
      id,
      name,
      intervalData: [],
      totalTotals: amounts[0],
    })),
    legend: spendingLegend(positiveCategories),
  };

  return (
    <>
      {positiveCategories.length > 0 ? (
        <DonutGraph
          style={{ height: 190 }}
          data={data}
          filters={[]}
          groupBy="Category"
          balanceTypeOp="totalTotals"
          viewLabels={false}
          showTooltip={false}
          solidPie
        />
      ) : hasNetCredits ? (
        <span>
          <Trans>No positive net spending to chart.</Trans>
        </span>
      ) : null}
      <CategoryLegend categories={positiveCategories} />
      {hasNetCredits && (
        <span>
          <Trans>
            Categories with net refunds are listed in Exact amounts, not shown
            as slices.
          </Trans>
        </span>
      )}
      <details>
        <summary>
          <Trans>Exact amounts</Trans>
        </summary>
        <dl style={{ margin: '4px 0' }}>
          {categories.map(category => (
            <View
              key={category.id}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 4,
              }}
            >
              <dt>{category.name}</dt>
              <dd style={{ margin: 0 }}>
                <ExactAmount amount={category.amounts[0]} />
              </dd>
            </View>
          ))}
        </dl>
      </details>
    </>
  );
}

export function NetSpendingTrends({
  categories,
  months,
}: {
  categories: SpendingCategory[];
  months: { id: string; label: string }[];
}) {
  const privacyMode = usePrivacyMode();
  const data: DataEntity = {
    ...emptyTotals,
    legend: spendingLegend(categories),
    intervalData: months.map((month, index) => ({
      ...emptyTotals,
      ...Object.fromEntries(
        categories.map(category => [
          categoryDataKey(category.id),
          category.amounts[index],
        ]),
      ),
      date: month.label,
    })),
  };

  return (
    <>
      <View style={{ height: 190, flexShrink: 0 }}>
        <StackedBarGraph
          style={{ flex: 1 }}
          data={data}
          filters={[]}
          groupBy="Interval"
          interval="Monthly"
          balanceTypeOp="totalTotals"
          viewLabels={false}
          showTooltip={!privacyMode}
          showZeroLine
          compact
        />
      </View>
      <CategoryLegend categories={categories} />
      <details>
        <summary>
          <Trans>Exact amounts</Trans>
        </summary>
        <View style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th scope="col">
                  <Trans>Month</Trans>
                </th>
                {categories.map(category => (
                  <th key={category.id} scope="col">
                    {category.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {months.map((month, index) => (
                <tr key={month.id}>
                  <th scope="row">{month.label}</th>
                  {categories.map(category => (
                    <td
                      key={category.id}
                      style={{ padding: '2px 6px', textAlign: 'right' }}
                    >
                      <ExactAmount amount={category.amounts[index]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </View>
      </details>
    </>
  );
}

function CategoryLegend({ categories }: { categories: SpendingCategory[] }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: 12,
        rowGap: 4,
      }}
    >
      {categories.map(category => (
        <View
          key={category.id}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
        >
          <View
            aria-hidden
            style={{
              width: 8,
              height: 8,
              backgroundColor: category.color,
              borderRadius: 2,
            }}
          />
          <span>{category.name}</span>
        </View>
      ))}
    </View>
  );
}

function ExactAmount({ amount }: { amount: number }) {
  const format = useFormat();
  return (
    <PrivacyFilter>
      <FinancialText>{format(amount, 'financial')}</FinancialText>
    </PrivacyFilter>
  );
}
