import { useEffect, useId, useState } from 'react';
import { Dialog, DialogTrigger } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Input } from '@actual-app/components/input';
import { Popover } from '@actual-app/components/popover';
import { theme } from '@actual-app/components/theme';
import { View, viewStyles } from '@actual-app/components/view';
import {
  addMonths,
  currentDay,
  currentMonth,
  lastDayOfMonth,
} from '@actual-app/core/shared/months';
import type {
  CategoryEntity,
  CategoryGroupEntity,
  CategorySpendingSettings,
  SpendingWidget,
} from '@actual-app/core/types/models';
import type { DataEntity } from '@actual-app/core/types/models/reports';

import { FinancialText } from '#components/FinancialText';
import { PrivacyFilter } from '#components/PrivacyFilter';
import { CategorySelector } from '#components/reports/CategorySelector';
import { NON_DRAGGABLE_AREA_CLASS_NAME } from '#components/reports/constants';
import { BarGraph } from '#components/reports/graphs/BarGraph';
import { LoadingIndicator } from '#components/reports/LoadingIndicator';
import { ReportCard } from '#components/reports/ReportCard';
import { ReportCardName } from '#components/reports/ReportCardName';
import {
  buildCategorySpendingSeries,
  resolveCategorySpendingMonths,
} from '#components/reports/spreadsheets/categorySpendingSeries';
import type { CategorySpendingRow } from '#components/reports/spreadsheets/categorySpendingSeries';
import { makeExpenditureMetricsQuery } from '#components/reports/spreadsheets/expenditureMetricsQuery';
import { useCategories } from '#hooks/useCategories';
import { useFormat } from '#hooks/useFormat';
import { usePrivacyMode } from '#hooks/usePrivacyMode';
import { liveQuery } from '#queries/liveQuery';

type CategorySpendingCardProps = {
  widgetId: string;
  isEditing?: boolean;
  meta?: SpendingWidget['meta'];
  settings: CategorySpendingSettings;
  onMetaChange: (meta: SpendingWidget['meta']) => void;
};

export function CategorySpendingCard({
  widgetId,
  isEditing,
  meta,
  settings,
  onMetaChange,
}: CategorySpendingCardProps) {
  const { t } = useTranslation();
  const [isRenaming, setIsRenaming] = useState(false);
  const name =
    meta?.name ||
    (settings.kind === 'breakdown'
      ? t('Monthly Spending Breakdown')
      : t('Category Spending Trends'));

  return (
    <ReportCard
      widgetId={widgetId}
      isEditing={isEditing}
      onRename={() => setIsRenaming(true)}
    >
      <section
        className={viewStyles}
        aria-label={name}
        style={{ height: '100%', minHeight: 0, padding: 16, gap: 12 }}
      >
        <ReportCardName
          name={name}
          isEditing={isRenaming}
          onChange={newName => {
            onMetaChange({ ...meta, name: newName });
            setIsRenaming(false);
          }}
          onClose={() => setIsRenaming(false)}
        />
        <CategorySpendingView
          settings={settings}
          onChange={categorySpending =>
            onMetaChange({ ...meta, categorySpending })
          }
        />
      </section>
    </ReportCard>
  );
}

type SpendingRows =
  | { range: string; rows: CategorySpendingRow[] }
  | { range: string; error: true };

function CategorySpendingView({
  settings,
  onChange,
}: {
  settings: CategorySpendingSettings;
  onChange: (settings: CategorySpendingSettings) => void;
}) {
  const { t, i18n } = useTranslation();
  const fromInputId = useId();
  const toInputId = useId();
  const { data: categories } = useCategories();
  const groups = (categories?.grouped ?? [])
    .filter(group => !group.is_income && !group.hidden)
    .map(group => ({
      ...group,
      categories:
        group.categories?.filter(
          category => !category.is_income && !category.hidden,
        ) ?? [],
    }))
    .filter(group => group.categories.length > 0);
  const expenseCategories = groups.flatMap(group => group.categories);
  const selected =
    settings.categoryIds === undefined
      ? expenseCategories
      : expenseCategories.filter(category =>
          settings.categoryIds?.includes(category.id),
        );
  const current = currentMonth();
  const months = resolveCategorySpendingMonths(settings, current);
  const from = months[0];
  const to = months[months.length - 1];
  const startDate = `${from}-01`;
  const endDate = to === current ? currentDay() : lastDayOfMonth(to);
  const range = `${startDate}/${endDate}`;
  const [result, setResult] = useState<SpendingRows>();
  const hasSelection = selected.length > 0;

  useEffect(() => {
    if (!hasSelection) {
      return;
    }
    const query = liveQuery<CategorySpendingRow>(
      makeExpenditureMetricsQuery({
        startDate,
        endDate,
        conditionsOpKey: '$and',
        filters: [],
      }),
      {
        onData: rows => setResult({ range, rows }),
        onError: () => setResult({ range, error: true }),
      },
    );
    return query.unsubscribe;
  }, [startDate, endDate, range, hasSelection]);

  const matchingResult = result?.range === range ? result : undefined;
  const monthly = settings.kind === 'breakdown';
  const formatter = new Intl.DateTimeFormat(i18n.language, {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  });
  const monthLabel = (month: string) =>
    formatter.format(new Date(`${month}-01T00:00:00Z`));

  const series =
    matchingResult && 'rows' in matchingResult
      ? buildCategorySpendingSeries(
          months,
          selected.map(category => category.id),
          matchingResult.rows,
        )
      : undefined;
  const hasActivity = series?.some(category =>
    category.amounts.some(amount => amount !== 0),
  );

  return (
    <>
      <View
        className={NON_DRAGGABLE_AREA_CLASS_NAME}
        style={{
          flexDirection: 'row',
          alignItems: 'end',
          flexWrap: 'wrap',
          gap: 8,
          flexShrink: 0,
        }}
      >
        {!monthly && (
          <SpendingMonthInput
            id={fromInputId}
            label={t('From month')}
            month={from}
            min={addMonths(to, -11)}
            max={to}
            onCommit={startMonth => onChange({ ...settings, startMonth })}
          />
        )}
        <SpendingMonthInput
          id={toInputId}
          label={monthly ? t('Month') : t('To month')}
          month={to}
          max={current}
          onCommit={endMonth =>
            onChange({
              ...settings,
              endMonth,
              startMonth:
                settings.startMonth && settings.startMonth <= endMonth
                  ? settings.startMonth
                  : undefined,
            })
          }
        />
        <CategorySpendingPicker
          groups={groups}
          selected={selected}
          onSave={categoryIds => onChange({ ...settings, categoryIds })}
        />
        {!monthly && (settings.startMonth || settings.endMonth) && (
          <Button
            size="small"
            onPress={() =>
              onChange({
                ...settings,
                startMonth: undefined,
                endMonth: undefined,
              })
            }
          >
            <Trans>Reset to last 12 months</Trans>
          </Button>
        )}
      </View>
      {to === current && (
        <span>
          <Trans>Current month is month to date.</Trans>
        </span>
      )}
      <View
        className={NON_DRAGGABLE_AREA_CLASS_NAME}
        style={{ flex: 1, minHeight: 0, overflow: 'auto', gap: 16 }}
      >
        {!categories ? (
          <LoadingIndicator />
        ) : !hasSelection ? (
          <span>
            <Trans>Choose at least one category.</Trans>
          </span>
        ) : matchingResult && 'error' in matchingResult ? (
          <span role="alert">
            <Trans>
              Spending could not be loaded. Try reloading the dashboard.
            </Trans>
          </span>
        ) : !series ? (
          <LoadingIndicator />
        ) : (
          <>
            {!hasActivity && (
              <span>
                <Trans>No net spending in this period.</Trans>
              </span>
            )}
            {monthly ? (
              <SpendingChart
                rows={series.map((entry, index) => ({
                  id: entry.categoryId,
                  label: selected[index].name,
                  amount: entry.amounts[0],
                }))}
              />
            ) : (
              series.map((entry, index) => (
                <section
                  key={entry.categoryId}
                  className={viewStyles}
                  aria-label={selected[index].name}
                  style={{ flexShrink: 0 }}
                >
                  <h3 style={{ margin: '0 0 4px', fontSize: 14 }}>
                    {selected[index].name}
                  </h3>
                  <SpendingChart
                    monthlyTrend
                    rows={months.map((month, monthIndex) => ({
                      id: month,
                      label: monthLabel(month),
                      amount: entry.amounts[monthIndex],
                    }))}
                  />
                </section>
              ))
            )}
          </>
        )}
      </View>
    </>
  );
}

function SpendingMonthInput({
  id,
  label,
  month,
  min,
  max,
  onCommit,
}: {
  id: string;
  label: string;
  month: string;
  min?: string;
  max: string;
  onCommit: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [invalid, setInvalid] = useState(false);
  return (
    <label htmlFor={id} style={{ display: 'grid', gap: 3 }}>
      {label}
      <Input
        key={month}
        id={id}
        type="month"
        size="small"
        defaultValue={month}
        placeholder={t('YYYY-MM')}
        min={min}
        max={max}
        aria-invalid={invalid || undefined}
        onUpdate={value => {
          const valid =
            /^\d{4}-(0[1-9]|1[0-2])$/.test(value) &&
            (!min || value >= min) &&
            value <= max;
          setInvalid(!valid);
          if (valid && value !== month) {
            onCommit(value);
          }
        }}
        onEnter={(_, event) => event.currentTarget.blur()}
      />
    </label>
  );
}

function CategorySpendingPicker({
  groups,
  selected,
  onSave,
}: {
  groups: CategoryGroupEntity[];
  selected: CategoryEntity[];
  onSave: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(selected);
  return (
    <DialogTrigger
      onOpenChange={open => {
        if (open) setDraft(selected);
      }}
    >
      <Button size="small">
        <Trans>Choose categories</Trans>
      </Button>
      <Popover>
        <Dialog aria-label={t('Choose categories')}>
          {({ close }) => (
            <View style={{ padding: 12, gap: 8, maxWidth: 'min(320px, 90vw)' }}>
              <View
                style={{ maxHeight: 'min(320px, 55vh)', overflowY: 'auto' }}
              >
                <CategorySelector
                  categoryGroups={groups}
                  selectedCategories={draft}
                  setSelectedCategories={setDraft}
                />
              </View>
              <Button
                variant="primary"
                onPress={() => {
                  onSave(draft.map(category => category.id));
                  close();
                }}
              >
                <Trans>Done</Trans>
              </Button>
            </View>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function SpendingChart({
  rows,
  monthlyTrend = false,
}: {
  rows: { id: string; label: string; amount: number }[];
  monthlyTrend?: boolean;
}) {
  const format = useFormat();
  const privacyMode = usePrivacyMode();
  const totals = (amount: number) => ({
    totalDebts: 0,
    totalAssets: 0,
    netAssets: 0,
    netDebts: -amount,
    totalTotals: 0,
    totalBudgeted: 0,
  });
  const graphData: DataEntity = {
    ...totals(0),
    data: monthlyTrend
      ? []
      : rows.map(row => ({
          id: row.id,
          name: row.label,
          intervalData: [],
          ...totals(row.amount),
        })),
    intervalData: monthlyTrend
      ? rows.map(row => ({ date: row.label, ...totals(row.amount) }))
      : [],
    legend: rows.map(row => ({
      id: row.id,
      name: row.label,
      dataKey: row.id,
      color: theme.reportsBlue,
    })),
  };

  return (
    <View style={{ flexShrink: 0, minWidth: 0 }}>
      <View style={{ height: 136 }}>
        <BarGraph
          compact
          style={{ flex: 1 }}
          data={graphData}
          filters={[]}
          groupBy={monthlyTrend ? 'Interval' : 'Category'}
          balanceTypeOp="netDebts"
          viewLabels={false}
          showTooltip={!privacyMode}
          netSpending
        />
      </View>
      <details>
        <summary>
          <Trans>Exact amounts</Trans>
        </summary>
        <dl style={{ margin: '4px 0' }}>
          {rows.map(row => (
            <View
              key={row.id}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 4,
              }}
            >
              <dt>{row.label}</dt>
              <dd style={{ margin: 0 }}>
                <PrivacyFilter>
                  <FinancialText>
                    {format(row.amount, 'financial')}
                  </FinancialText>
                </PrivacyFilter>
              </dd>
            </View>
          ))}
        </dl>
      </details>
    </View>
  );
}
