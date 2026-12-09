import { useRef, useState } from 'react';
import { Dialog, Heading } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Popover } from '@actual-app/components/popover';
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
  const { t } = useTranslation();
  const rankedCategories = [...categories].sort(
    (first, second) => second.amounts[0] - first.amounts[0],
  );
  const positiveCategories = rankedCategories.filter(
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
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        flexShrink: 0,
        gap: 16,
      }}
    >
      <View style={{ flex: '1 1 190px', minWidth: 0, gap: 8 }}>
        <dl aria-label={t('Exact amounts')} style={{ margin: 0 }}>
          {rankedCategories.map(category => (
            <View
              key={category.id}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                alignItems: 'baseline',
                gap: 8,
                padding: '3px 0',
              }}
            >
              <dt style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span
                  aria-hidden
                  style={{
                    width: 8,
                    height: 8,
                    flexShrink: 0,
                    borderRadius: 2,
                    backgroundColor: category.color,
                  }}
                />
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  {category.name}
                </span>
              </dt>
              <dd style={{ margin: 0, textAlign: 'right' }}>
                <ExactAmount amount={category.amounts[0]} />
              </dd>
            </View>
          ))}
        </dl>
        {hasNetCredits && (
          <span>
            <Trans>Net refunds are listed but not shown as pie slices.</Trans>
          </span>
        )}
      </View>
      {positiveCategories.length > 0 && (
        <View style={{ flex: '1 1 190px', minWidth: 0 }}>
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
        </View>
      )}
    </View>
  );
}

export function NetSpendingTrends({
  categories,
  months,
}: {
  categories: SpendingCategory[];
  months: { id: string; label: string }[];
}) {
  const { t } = useTranslation();
  const privacyMode = usePrivacyMode();
  const chartRef = useRef<HTMLDivElement>(null);
  const [selectedMonthId, setSelectedMonthId] = useState<string>();
  if (privacyMode && selectedMonthId) {
    setSelectedMonthId(undefined);
  }
  const selectedIndex = privacyMode
    ? -1
    : months.findIndex(month => month.id === selectedMonthId);
  const selectedMonth = months[selectedIndex];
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
      intervalStartDate: month.id,
    })),
  };

  return (
    <>
      <View ref={chartRef} style={{ height: 190, flexShrink: 0 }}>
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
          onIntervalSelect={privacyMode ? undefined : setSelectedMonthId}
        />
      </View>
      <CategoryLegend categories={categories} />
      {selectedMonth && (
        <Popover
          triggerRef={chartRef}
          isOpen
          isNonModal
          offset={6}
          placement="top start"
          shouldCloseOnInteractOutside={element =>
            !(
              chartRef.current?.contains(element) &&
              element.closest('.recharts-bar-rectangle')
            )
          }
          onOpenChange={open => {
            if (!open) setSelectedMonthId(undefined);
          }}
          style={{ width: 'min(340px, calc(100vw - 24px))', overflowY: 'auto' }}
        >
          <Dialog>
            <View style={{ padding: 12, gap: 8 }}>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Heading slot="title" style={{ margin: 0, fontSize: 14 }}>
                  {t('Spending breakdown: {{month}}', {
                    month: selectedMonth.label,
                  })}
                </Heading>
                <Button
                  size="small"
                  autoFocus
                  onPress={() => setSelectedMonthId(undefined)}
                >
                  <Trans>Close</Trans>
                </Button>
              </View>
              <section
                key={selectedMonth.id}
                aria-label={t('Category amounts')}
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Make overflow scrollable by keyboard.
                tabIndex={0}
                style={{
                  maxHeight: 'min(260px, 30vh)',
                  overflowY: 'auto',
                  // Overlay scrollbars do not reserve room beside the amounts.
                  paddingInlineEnd: 16,
                }}
              >
                <MonthAmounts categories={categories} index={selectedIndex} />
              </section>
            </View>
          </Dialog>
        </Popover>
      )}
    </>
  );
}

function MonthAmounts({
  categories,
  index,
}: {
  categories: SpendingCategory[];
  index: number;
}) {
  const total = categories.reduce(
    (sum, category) => sum + category.amounts[index],
    0,
  );
  const rowStyle = {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'baseline',
    gap: 8,
    padding: '3px 0',
  };
  return (
    <dl style={{ margin: 0 }}>
      {categories
        .filter(category => category.amounts[index] !== 0)
        .map(category => (
          <View key={category.id} style={rowStyle}>
            <dt style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  flexShrink: 0,
                  borderRadius: 2,
                  backgroundColor: category.color,
                }}
              />
              <span style={{ overflowWrap: 'anywhere' }}>{category.name}</span>
            </dt>
            <dd style={{ margin: 0, textAlign: 'right' }}>
              <ExactAmount amount={category.amounts[index]} />
            </dd>
          </View>
        ))}
      <View style={{ ...rowStyle, fontWeight: 600 }}>
        <dt>
          <Trans>Net total</Trans>
        </dt>
        <dd style={{ margin: 0, textAlign: 'right' }}>
          <ExactAmount amount={total} />
        </dd>
      </View>
    </dl>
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
