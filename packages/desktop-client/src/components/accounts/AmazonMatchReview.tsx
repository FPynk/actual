import { Fragment, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { maxAmazonAttachmentBatchSize } from '@actual-app/core/shared/amazon-notes';
import { getDecimalPlaces } from '@actual-app/core/shared/currencies';

import { FinancialText } from '#components/FinancialText';

import type { AmazonReviewOption, AmazonReviewRow } from './amazon-matcher';
import type { AmazonAttachmentSelection } from './amazon-notes';
import { amazonReviewProductText } from './amazon-review-product-text';
import { AmazonReviewResolution } from './AmazonReviewResolution';

export type AmazonReviewSelection = {
  selectedIds: readonly string[];
  hiddenCount: number;
};

type AmazonMatchReviewProps = {
  rows: readonly AmazonReviewRow[];
  source?: 'pdf' | 'zip';
  onSelectionChange?: (selection: AmazonReviewSelection) => void;
  onPreviewSelected?: (selection: AmazonReviewSelection) => void;
  onAttachSelected?: (
    selection: AmazonReviewSelection & { entries: AmazonAttachmentSelection[] },
  ) => void;
};

type Filter = AmazonReviewRow['status'] | 'all';
type SortField = 'date' | 'payee' | 'amount' | 'status';

const cell: CSSProperties = {
  padding: '8px 10px',
  borderBottom: `1px solid ${theme.tableBorder}`,
  verticalAlign: 'top',
  textAlign: 'start',
};
const header: CSSProperties = {
  ...cell,
  backgroundColor: theme.tableHeaderBackground,
  color: theme.tableHeaderText,
  position: 'sticky',
  top: 0,
  zIndex: 1,
};
const controls: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
};

export function AmazonMatchReview({
  rows,
  onSelectionChange,
  onAttachSelected,
  onPreviewSelected,
  source = 'zip',
}: AmazonMatchReviewProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const [filter, setFilter] = useState<Filter>('matched');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ field: SortField; descending: boolean }>({
    field: 'date',
    descending: true,
  });
  const [deselected, setDeselected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [resolving, setResolving] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [choices, setChoices] = useState<
    ReadonlyMap<string, AmazonReviewOption>
  >(() => new Map());
  const [approvedMismatches, setApprovedMismatches] = useState<
    ReadonlySet<string>
  >(() => new Set());

  function selectedOption(row: AmazonReviewRow) {
    return choices.get(row.id) ?? (canSelect(row) ? row.options[0] : undefined);
  }
  const reservations = new Map<string, Set<string>>();
  for (const row of rows) {
    const option = selectedOption(row);
    if (!option || deselected.has(row.id)) continue;
    const key = optionKey(option);
    const owners = reservations.get(key) ?? new Set<string>();
    owners.add(row.id);
    reservations.set(key, owners);
  }
  function isReserved(option: AmazonReviewOption, transactionId: string) {
    const owners = reservations.get(optionKey(option));
    return Boolean(owners && (owners.size > 1 || !owners.has(transactionId)));
  }
  function choose(
    row: AmazonReviewRow,
    option?: AmazonReviewOption,
    approvedMismatch = false,
  ) {
    if (option && isReserved(option, row.id)) return;
    setApprovedMismatches(previous => {
      const next = new Set(previous);
      if (option && approvedMismatch) next.add(row.id);
      else next.delete(row.id);
      return next;
    });
    setChoices(previous => {
      const next = new Map(previous);
      if (option) next.set(row.id, option);
      else next.delete(row.id);
      return next;
    });
    setDeselected(previous => {
      const next = new Set(previous);
      if (option) next.delete(row.id);
      else next.add(row.id);
      return next;
    });
  }

  const filters: [Filter, string][] = [
    ['all', t('All')],
    ['matched', t('Matched')],
    ['needs-review', t('Needs review')],
    ['unmatched', t('Unmatched')],
    ['previously-attached', t('Previously attached')],
  ];
  const statusLabels = {
    matched: t('Matched'),
    'needs-review': t('Needs review'),
    unmatched: t('Unmatched'),
    'previously-attached': t('Already attached'),
  };
  const counts: Record<Filter, number> = {
    all: rows.length,
    matched: 0,
    'needs-review': 0,
    unmatched: 0,
    'previously-attached': 0,
  };
  for (const row of rows) {
    counts[row.status]++;
  }

  const query = search.trim().toLocaleLowerCase(locale);
  const visibleRows = rows.filter(
    row =>
      (filter === 'all' || row.status === filter) &&
      matchesSearch(
        choices.has(row.id) ? { ...row, options: [choices.get(row.id)!] } : row,
        query,
        locale,
      ),
  );
  const sortedRows = [...visibleRows].sort((left, right) => {
    let difference: number;
    switch (sort.field) {
      case 'amount':
        difference = left.amount - right.amount;
        break;
      case 'payee':
        difference =
          left.payee.localeCompare(right.payee, locale) ||
          left.account.localeCompare(right.account, locale);
        break;
      case 'status':
        difference = statusLabels[left.status].localeCompare(
          statusLabels[right.status],
          locale,
        );
        break;
      default:
        difference = left.date.localeCompare(right.date);
        break;
    }
    return sort.descending ? -difference : difference;
  });

  const selectedIds = useMemo(
    () =>
      rows
        .filter(
          row =>
            (choices.has(row.id) || canSelect(row)) && !deselected.has(row.id),
        )
        .map(row => row.id),
    [rows, deselected, choices],
  );
  const selectedHere = visibleRows.filter(
    row => selectedOption(row) && !deselected.has(row.id),
  ).length;
  const hiddenCount = selectedIds.length - selectedHere;
  const selection = useMemo(
    () => ({ selectedIds, hiddenCount }),
    [selectedIds, hiddenCount],
  );
  useEffect(() => {
    onSelectionChange?.(selection);
  }, [onSelectionChange, selection]);

  function sortColumn(field: SortField, label: string) {
    const isSorted = sort.field === field;
    return (
      <th
        scope="col"
        style={header}
        aria-sort={
          isSorted ? (sort.descending ? 'descending' : 'ascending') : undefined
        }
      >
        <Button
          variant="bare"
          onPress={() =>
            setSort({ field, descending: isSorted && !sort.descending })
          }
        >
          {label}{' '}
          {isSorted && (
            <span aria-hidden="true">{sort.descending ? '↓' : '↑'}</span>
          )}
        </Button>
      </th>
    );
  }

  return (
    <section
      aria-label={t('Amazon match results')}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        minWidth: 0,
        minHeight: 0,
      }}
    >
      <input
        type="search"
        aria-label={t('Search Amazon match results')}
        placeholder={t('Search payee, product, order ID or amount')}
        value={search}
        onChange={event => setSearch(event.currentTarget.value)}
        style={{
          width: 'min(100%, 420px)',
          padding: '8px 10px',
          boxSizing: 'border-box',
          color: theme.tableText,
          backgroundColor: theme.tableHeaderBackground,
          border: `1px solid ${theme.tableBorder}`,
          borderRadius: 4,
        }}
      />
      <fieldset
        aria-label={t('Match status filters')}
        style={{
          ...controls,
          flexShrink: 0,
          border: 0,
          margin: 0,
          padding: '8px 0',
          minWidth: 0,
        }}
      >
        {filters.map(([key, label]) => (
          <Button
            key={key}
            variant={filter === key ? 'primary' : 'normal'}
            aria-pressed={filter === key}
            onPress={() => setFilter(key)}
          >
            {label} {counts[key]}
          </Button>
        ))}
      </fieldset>
      <section
        aria-label={t('Review transactions')}
        style={{
          overflow: 'auto',
          maxHeight: '56vh',
          minHeight: 0,
          border: `1px solid ${theme.tableBorder}`,
          borderRadius: 4,
        }}
      >
        <table
          style={{
            width: '100%',
            minWidth: 620,
            borderSpacing: 0,
            tableLayout: 'fixed',
            color: theme.tableText,
          }}
        >
          <colgroup>
            <col style={{ width: 40 }} />
            <col style={{ width: 124 }} />
            <col style={{ width: '21%' }} />
            <col style={{ width: 114 }} />
            <col />
            <col style={{ width: 126 }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" style={header} aria-label={t('Selection')} />
              {sortColumn('date', t('Date'))}
              {sortColumn('payee', t('Payee / Account'))}
              {sortColumn('amount', t('Amount'))}
              <th scope="col" style={header}>
                <Trans>Amazon items</Trans>
              </th>
              {sortColumn('status', t('Status'))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map(row => {
              const isExpanded = expanded.has(row.id);
              const isConflict =
                row.status === 'needs-review' && row.options.length > 1;
              const canResolve =
                row.status === 'needs-review' ||
                (row.status === 'unmatched' && row.amount < 0) ||
                (row.status === 'matched' &&
                  row.amount < 0 &&
                  Boolean(row.manualOptions?.length)) ||
                (row.status === 'previously-attached' &&
                  row.attachment?.status === 'different');
              const isResolving = resolving.has(row.id);
              const choice = choices.get(row.id);
              return (
                <Fragment key={row.id}>
                  <tr>
                    <td style={cell}>
                      {selectedOption(row) && (
                        <input
                          type="checkbox"
                          aria-label={t(
                            'Select {{payee}} transaction on {{date}}',
                            { payee: row.payee, date: row.date },
                          )}
                          checked={!deselected.has(row.id)}
                          disabled={
                            deselected.has(row.id) &&
                            isReserved(selectedOption(row)!, row.id)
                          }
                          onChange={() => {
                            if (
                              choices.has(row.id) &&
                              !deselected.has(row.id)
                            ) {
                              choose(row);
                            } else {
                              setDeselected(values => toggleId(values, row.id));
                            }
                          }}
                        />
                      )}
                    </td>
                    <td style={cell}>
                      <time dateTime={row.date}>{row.date}</time>
                    </td>
                    <td style={{ ...cell, overflowWrap: 'anywhere' }}>
                      {row.payee}
                      <div style={{ color: theme.tableTextSubdued }}>
                        {row.account}
                      </div>
                    </td>
                    <td style={cell}>
                      <FinancialText as="span">
                        {formatAmount(row.amount, row.currency, locale)}
                      </FinancialText>
                    </td>
                    <td style={cell}>
                      <AmazonReviewItems
                        row={choice ? { ...row, options: [choice] } : row}
                        isExpanded={isExpanded}
                        isConflict={isConflict}
                        onToggle={() =>
                          setExpanded(values => toggleId(values, row.id))
                        }
                      />
                      {choice && (
                        <div>
                          {t('Selected: {{order}}', { order: choice.orderId })}
                        </div>
                      )}
                      {canResolve && (
                        <Button
                          variant="bare"
                          aria-expanded={isResolving}
                          onPress={() =>
                            setResolving(values => toggleId(values, row.id))
                          }
                        >
                          {isResolving
                            ? t('Hide choices')
                            : row.status === 'previously-attached'
                              ? t('Compare Amazon details')
                              : row.status === 'unmatched' ||
                                  row.status === 'matched'
                                ? t('Search Amazon orders')
                                : t('Review options')}
                        </Button>
                      )}
                      {row.status === 'previously-attached' &&
                        row.attachment?.status === 'malformed' && (
                          <div>
                            <Trans>
                              Amazon note boundaries are invalid or ambiguous;
                              replacement is unavailable.
                            </Trans>
                          </div>
                        )}
                      {row.status === 'previously-attached' &&
                        row.attachment?.status === 'unavailable' && (
                          <div>
                            {row.attachment.unsafeZipReplacement ? (
                              <Trans>
                                Replacement is unavailable because the existing
                                Amazon Notes are incomplete or unfamiliar.
                              </Trans>
                            ) : row.attachment.pdfBlockReason ? (
                              <Trans>
                                PDF cannot replace priced or uncertain Amazon
                                details.
                              </Trans>
                            ) : (
                              <Trans>
                                No comparable details were found in this export.
                              </Trans>
                            )}
                          </div>
                        )}
                    </td>
                    <td style={cell}>
                      {choices.has(row.id)
                        ? row.status === 'previously-attached'
                          ? t('Replacement selected')
                          : t('Manual match')
                        : isConflict
                          ? t('Conflict')
                          : statusLabels[row.status]}
                    </td>
                  </tr>
                  {canResolve && isResolving && (
                    <tr>
                      <td colSpan={6} style={{ ...cell, padding: '12px 24px' }}>
                        <AmazonReviewResolution
                          row={row}
                          selected={choice}
                          isReserved={option => isReserved(option, row.id)}
                          onChoose={(option, approvedMismatch) =>
                            choose(row, option, approvedMismatch)
                          }
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {sortedRows.length === 0 && (
              <tr>
                <td colSpan={6} style={{ ...cell, padding: 20 }}>
                  {query
                    ? t('No transactions match your search.')
                    : t('No transactions in this view.')}
                  {query && (
                    <Button
                      variant="bare"
                      style={{ marginInlineStart: 8 }}
                      onPress={() => setSearch('')}
                    >
                      <Trans>Clear search</Trans>
                    </Button>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <footer
        style={{
          ...controls,
          flexShrink: 0,
          marginTop: 'auto',
          paddingBlock: 12,
        }}
      >
        <output style={{ flex: '1 1 280px' }}>
          <strong>
            {t('{{count}} selected', { count: selectedIds.length })}
          </strong>
          {' · '}
          {t('{{count}} selected here', { count: selectedHere })}
          {' · '}
          {t('{{count}} hidden by filters', { count: hiddenCount })}
        </output>
        {selectedIds.length > maxAmazonAttachmentBatchSize && (
          <div
            role="alert"
            style={{ flexBasis: '100%', color: theme.warningText }}
          >
            <Trans>
              Select 1,000 or fewer transactions at a time. Deselect some and
              attach them in another batch.
            </Trans>
          </div>
        )}
        {rows.some(row => canSelect(row) && deselected.has(row.id)) && (
          <Button
            variant="bare"
            onPress={() =>
              setDeselected(
                values =>
                  new Set(
                    [...values].filter(id => {
                      const row = rows.find(candidate => candidate.id === id);
                      return (
                        !row ||
                        !canSelect(row) ||
                        isReserved(row.options[0], row.id)
                      );
                    }),
                  ),
              )
            }
          >
            <Trans>Select all</Trans>
          </Button>
        )}
        <Button
          variant="bare"
          isDisabled={!selectedIds.length}
          onPress={() => {
            setChoices(new Map());
            setApprovedMismatches(new Set());
            setDeselected(values => new Set([...values, ...selectedIds]));
          }}
        >
          <Trans>Deselect all</Trans>
        </Button>
        <Button
          variant="primary"
          isDisabled={
            !selectedIds.length ||
            selectedIds.length > maxAmazonAttachmentBatchSize ||
            (!onAttachSelected && !onPreviewSelected)
          }
          onPress={() => {
            if (onPreviewSelected) {
              onPreviewSelected(selection);
              return;
            }
            const entries = rows.flatMap(row => {
              const option = selectedOption(row);
              if (!option || !row.snapshot || deselected.has(row.id)) return [];
              if (
                source !== 'pdf' &&
                option.kind === 'purchase' &&
                (!option.lineTotals ||
                  option.lineTotals.length !== option.products.length ||
                  option.lineTotals.some(
                    value =>
                      !/^-?\d+(?:\.\d+)?$/.test(value) ||
                      !Number.isFinite(Number(value)),
                  ))
              ) {
                return [];
              }
              const format = (amount: number) =>
                new Intl.NumberFormat('en-US', {
                  style: 'currency',
                  currency: row.currency,
                  minimumFractionDigits: getDecimalPlaces(row.currency),
                  maximumFractionDigits: getDecimalPlaces(row.currency),
                }).format(amount / 10 ** getDecimalPlaces(row.currency));
              const details =
                option.kind === 'purchase' && source === 'pdf'
                  ? {
                      kind: 'purchase' as const,
                      source: 'pdf' as const,
                      orderId: option.orderId,
                      productText: amazonReviewProductText(option),
                      amount: option.amount,
                      date: option.date,
                      currency: option.currency ?? row.currency,
                      ...(approvedMismatches.has(row.id)
                        ? {
                            mismatchApproval: {
                              transactionId: row.id,
                              orderId: option.orderId,
                              bankAmount: Math.abs(row.amount),
                              orderAmount: option.amount,
                              currency: option.currency ?? row.currency,
                            },
                          }
                        : {}),
                    }
                  : option.kind === 'purchase'
                    ? {
                        kind: 'purchase' as const,
                        orderId: option.orderId,
                        items: option.products.map((productName, index) => ({
                          productName,
                          lineTotal: format(
                            Number(option.lineTotals?.[index]) *
                              10 ** getDecimalPlaces(row.currency),
                          ),
                        })),
                      }
                    : {
                        kind: 'refund' as const,
                        orderId: option.orderId,
                        refundAmount: format(option.amount),
                        originalItems: option.products,
                        identity: {
                          date: option.refundDate!,
                          currency: option.currency!,
                          amount: option.amount,
                        },
                      };
              return [
                {
                  snapshot: row.snapshot,
                  details,
                  replace: row.status === 'previously-attached',
                },
              ];
            });
            onAttachSelected?.({ ...selection, entries });
          }}
        >
          {onPreviewSelected
            ? t('Review selected ({{count}})', { count: selectedIds.length })
            : t('Attach selected ({{count}})', { count: selectedIds.length })}
        </Button>
        {!onAttachSelected && (
          <div style={{ flexBasis: '100%', color: theme.tableTextSubdued }}>
            <Trans>
              Attachment saving is not available yet. No transactions have been
              changed.
            </Trans>
          </div>
        )}
      </footer>
    </section>
  );
}

function AmazonReviewItems({
  row,
  isExpanded,
  isConflict,
  onToggle,
}: {
  row: AmazonReviewRow;
  isExpanded: boolean;
  isConflict: boolean;
  onToggle: () => void;
}) {
  const { t, i18n } = useTranslation();
  const firstOption = row.options[0];
  const reason = row.reason;
  const explanations = {
    'purchase-conflict': t(
      'More than one purchase could match this transaction.',
    ),
    'purchase-date-tie': t(
      'Multiple transactions are equally close to this order.',
    ),
    'refund-conflict': t('Multiple refunds or deposits qualify.'),
    'duplicate-refund': t('The Amazon export lists duplicate refunds.'),
    'already-attached-refund': t(
      'This refund is already attached to another transaction.',
    ),
    'unidentified-refund': t(
      'An older refund for this order lacks date or currency details. Review its existing Notes before matching.',
    ),
    'unknown-refund-destination': t(
      'The Amazon export does not identify the refund destination.',
    ),
    'no-eligible-purchase': t('No exact purchase match within 3 days.'),
    'no-eligible-refund': t('No qualifying Amazon refund.'),
    'unsupported-refund-currency': t(
      'Refund matching is unavailable for this currency.',
    ),
    'zero-amount': t('A zero-amount transaction cannot be matched.'),
  };
  const explanation = reason ? explanations[reason] : undefined;

  if (row.status === 'needs-review') {
    return <div style={{ color: theme.tableTextSubdued }}>{explanation}</div>;
  }

  if (!firstOption) {
    if (row.status === 'previously-attached') {
      return <Trans>Transaction notes already contain Amazon details.</Trans>;
    }
    return (
      <span>{explanation ?? t('No qualifying Amazon order or refund.')}</span>
    );
  }
  const showingAlternatives = isConflict;
  const isRefund = firstOption.kind === 'refund';
  return (
    <>
      {explanation && (
        <div style={{ color: theme.tableTextSubdued }}>{explanation}</div>
      )}
      {!isExpanded &&
        showingAlternatives &&
        t('{{count}} possible matches', { count: row.options.length })}
      {!isExpanded && !showingAlternatives && (
        <>
          {isRefund && (
            <strong>
              {firstOption.products.length > 0 ? (
                <Trans>Refund · Original order items</Trans>
              ) : (
                <Trans>Refund</Trans>
              )}
            </strong>
          )}
          <ProductNames
            products={firstOption.products}
            unsegmented={firstOption.unsegmentedProductText}
            expanded={false}
          />
        </>
      )}
      {isExpanded &&
        row.options.map(option => (
          <div
            key={optionKey(option)}
            style={{ marginBlock: 6, overflowWrap: 'anywhere' }}
          >
            <div style={{ color: theme.tableTextSubdued }}>
              {option.kind === 'refund' ? t('Refund') : t('Order')}{' '}
              {option.orderId}
              {' · '}
              <time dateTime={option.refundDate ?? option.date}>
                {option.refundDate ?? option.date}
              </time>
              {' · '}
              <FinancialText as="span">
                {formatAmount(
                  option.amount,
                  row.currency,
                  i18n.resolvedLanguage,
                )}
              </FinancialText>
            </div>
            {option.qualifyingDate && (
              <div>
                {t('Matching date: {{date}}', { date: option.qualifyingDate })}
              </div>
            )}
            {option.kind === 'refund' && option.products.length > 0 && (
              <strong>
                <Trans>Original order items</Trans>
              </strong>
            )}
            <ProductNames
              products={option.products}
              unsegmented={option.unsegmentedProductText}
              lineTotals={option.lineTotals}
              currency={option.currency ?? row.currency}
              expanded
            />
          </div>
        ))}
      <Button variant="bare" aria-expanded={isExpanded} onPress={onToggle}>
        {showingAlternatives
          ? isExpanded
            ? t('Hide options')
            : t('Review options')
          : isExpanded
            ? t('Hide details')
            : isRefund
              ? t('View refund details')
              : t('View order details')}
      </Button>
    </>
  );
}

function ProductNames({
  products,
  unsegmented,
  lineTotals,
  currency,
  expanded,
}: {
  products: readonly string[];
  unsegmented?: AmazonReviewOption['unsegmentedProductText'];
  lineTotals?: readonly string[];
  currency?: string;
  expanded: boolean;
}) {
  const text = amazonReviewProductText({
    products,
    unsegmentedProductText: unsegmented,
  });
  return (
    <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
      {unsegmented && (
        <li>
          <Trans>
            Product text includes a page break; item boundaries may be unclear.
          </Trans>
        </li>
      )}
      {text.map((product, index) => (
        <li
          key={`${index}:${product}`}
          style={
            expanded
              ? { overflowWrap: 'anywhere' }
              : {
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }
          }
        >
          {product}
          {expanded && !unsegmented && lineTotals?.[index] && (
            <span>
              {' '}
              · {lineTotals[index]} {currency}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function canSelect(row: AmazonReviewRow) {
  return row.status === 'matched' && row.options.length === 1;
}

function optionKey(option: AmazonReviewOption) {
  return option.kind === 'purchase'
    ? `purchase:${option.orderId}`
    : `refund:${option.orderId}:${option.refundDate ?? option.date}:${option.amount}:${option.currency ?? ''}`;
}

function toggleId(ids: ReadonlySet<string>, id: string) {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

function formatAmount(amount: number, currency: string, locale?: string) {
  const decimalPlaces = getDecimalPlaces(currency);
  const displayedPlaces =
    amount % 100 !== 0 ? Math.max(2, decimalPlaces) : decimalPlaces;
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: displayedPlaces,
    maximumFractionDigits: displayedPlaces,
  };
  if (/^[A-Za-z]{3}$/.test(currency)) {
    options.style = 'currency';
    options.currency = currency;
  }
  return new Intl.NumberFormat(locale, options).format(amount / 100);
}

function matchesSearch(row: AmazonReviewRow, query: string, locale?: string) {
  if (!query) return true;
  return [
    row.payee,
    row.account,
    row.date,
    formatAmount(row.amount, row.currency, locale),
    (row.amount / 100).toString(),
    ...row.options.flatMap(option => [
      option.orderId,
      ...option.products,
      ...(option.unsegmentedProductText ?? []).flatMap(section => [
        section.before,
        section.after,
      ]),
    ]),
  ].some(value => value.toLocaleLowerCase(locale).includes(query));
}
