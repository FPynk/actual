import {
  currencies,
  getDecimalPlaces,
} from '@actual-app/core/shared/currencies';

import type { AmazonExport } from './amazon-export';
import {
  amazonRefundKey,
  canReplaceAmazonPurchaseWithZip,
  parseAmazonNotes,
  planAmazonNoteUpdate,
  planAmazonPdfNotePreview,
} from './amazon-notes';
import type {
  AmazonAttachmentSnapshot,
  AmazonPdfNotePreview,
} from './amazon-notes';
import type { reconcileAmazonPdfOrders } from './amazon-pdf-batch';
import { amazonReviewProductText } from './amazon-review-product-text';

export type AmazonMatchingData =
  | AmazonExport
  | {
      source: 'pdf';
      orders: ReturnType<typeof reconcileAmazonPdfOrders>['orders'];
    };

type UnsegmentedProductText = NonNullable<
  ReturnType<
    typeof reconcileAmazonPdfOrders
  >['orders'][number]['unsegmentedProductText']
>;

type AmazonTransaction = {
  id: string;
  date: string;
  payee: string;
  account: string;
  amount: number;
  currency: string;
  snapshot?: AmazonAttachmentSnapshot;
};

type AmazonNotesLookup = {
  purchaseOwners: ReadonlyMap<string, ReadonlySet<string>>;
  refundOwners?: ReadonlyMap<string, ReadonlySet<string>>;
  unresolvedRefundOrderIds?: ReadonlySet<string>;
  attachedTransactionIds: ReadonlySet<string>;
  notesByTransaction?: ReadonlyMap<string, string>;
};

export type AmazonReviewOption = {
  orderId: string;
  products: readonly string[];
  amount: number;
  date: string;
  refundDate?: string;
  kind: 'purchase' | 'refund';
  currency?: string;
  lineTotals?: readonly string[];
  unsegmentedProductText?: UnsegmentedProductText;
  matchDates?: readonly string[];
  qualifyingDate?: string;
  dateGapDays?: number;
  unknownDestination?: boolean;
};

export type AmazonReviewRow = AmazonTransaction & {
  status: 'matched' | 'needs-review' | 'unmatched' | 'previously-attached';
  options: readonly AmazonReviewOption[];
  manualOptions?: readonly AmazonReviewOption[];
  attachment?: {
    status: 'identical' | 'different' | 'unavailable' | 'malformed';
    current?: string;
    proposed?: string;
    option?: AmazonReviewOption;
    unsafeZipReplacement?: boolean;
    pdfBlockReason?: Extract<
      AmazonPdfNotePreview,
      { status: 'blocked' }
    >['reason'];
  };
  reason?:
    | 'purchase-conflict'
    | 'purchase-date-tie'
    | 'refund-conflict'
    | 'duplicate-refund'
    | 'unknown-refund-destination'
    | 'already-attached-refund'
    | 'unidentified-refund'
    | 'unsupported-refund-currency'
    | 'no-eligible-purchase'
    | 'no-eligible-refund'
    | 'zero-amount';
};

const amazonPayee =
  /^(?:amazon|amzn)(?:\.com|\s+(?:mktpl(?:ace)?|prime))?(?:\s*\*\s*[a-z0-9]+)?$/i;
const millisecondsPerDay = 86_400_000;
const matchWindow = 3;
const maximumCandidateComparisons = 250_000;

function normalizeCurrency(currency: string) {
  return currency.trim().toUpperCase();
}

function readMinorUnits(value: string, currency: string) {
  if (!currencies.some(item => item.code === currency)) return NaN;
  const decimalPlaces = getDecimalPlaces(currency);
  const parts = /^(-?\d+)(?:\.(\d+))?$/.exec(value);
  if (!parts) return NaN;
  const fraction = (parts[2] ?? '').replace(/0+$/, '');
  if (fraction.length > decimalPlaces) return NaN;
  const amount = Number(parts[1] + fraction.padEnd(decimalPlaces, '0'));
  return Number.isSafeInteger(amount) ? amount : NaN;
}

function readActualAmount(value: string, currency: string) {
  const minorUnits = readMinorUnits(value, currency);
  if (!Number.isSafeInteger(minorUnits)) return NaN;
  const scaleDifference = 2 - getDecimalPlaces(currency);
  const amount =
    scaleDifference >= 0
      ? minorUnits * 10 ** scaleDifference
      : minorUnits / 10 ** -scaleDifference;
  return Number.isSafeInteger(amount) ? amount : NaN;
}

function collectOrders(data: AmazonMatchingData) {
  const orders = new Map<
    string,
    {
      orderId: string;
      currency: string;
      products: string[];
      lineTotals: string[];
      amount: number;
      orderDates: Set<string>;
      shipDates: Set<string>;
      unsegmentedProductText?: UnsegmentedProductText;
    }
  >();
  if ('source' in data) {
    for (const order of data.orders) {
      const currency = normalizeCurrency(order.currency);
      const key = JSON.stringify([order.orderId, currency]);
      const existing = orders.get(key);
      if (existing) {
        existing.amount = NaN;
        continue;
      }
      orders.set(key, {
        orderId: order.orderId,
        currency,
        amount: readActualAmount(order.total ?? '', currency),
        products: [...order.products],
        lineTotals: [],
        orderDates: new Set(order.date ? [order.date] : []),
        shipDates: new Set(),
        ...(order.unsegmentedProductText
          ? { unsegmentedProductText: order.unsegmentedProductText }
          : {}),
      });
    }
    return filterUsableOrders(orders);
  }
  for (const item of data.orderItems) {
    const currency = normalizeCurrency(item.currency);
    if (!item.orderId || !currency) continue;
    const key = JSON.stringify([item.orderId, currency]);
    let order = orders.get(key);
    if (!order) {
      order = {
        orderId: item.orderId,
        currency,
        amount: 0,
        products: [],
        lineTotals: [],
        orderDates: new Set(),
        shipDates: new Set(),
      };
      orders.set(key, order);
    }
    order.amount += readActualAmount(item.total, currency);
    if (!Number.isSafeInteger(order.amount)) order.amount = NaN;
    order.products.push(item.productName);
    order.lineTotals.push(item.total);
    order.orderDates.add(item.orderDate);
    order.shipDates.add(item.shipDate);
  }
  return filterUsableOrders(orders);
}

function filterUsableOrders<
  T extends {
    orderId: string;
    products: string[];
    unsegmentedProductText?: UnsegmentedProductText;
  },
>(orders: Map<string, T>) {
  return new Map(
    [...orders].filter(([, order]) => {
      const text = amazonReviewProductText(order);
      return (
        /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(order.orderId) &&
        text.length > 0 &&
        text.every(item => item.trim().length > 0)
      );
    }),
  );
}

function refundDestination(value: string | null) {
  const destination = value?.toLowerCase().replace(/[\s_-]/g, '');
  switch (destination) {
    case 'giftcertificate':
    case 'electronicgiftcertificate':
      return 'gift';
    case 'bankaccount':
    case 'creditcard':
    case 'debitcard':
      return 'bank';
    default:
      return 'unknown';
  }
}

export function summarizeAmazonExport(data: AmazonExport) {
  return {
    positiveOrders: [...collectOrders(data).values()].filter(
      order => order.amount > 0,
    ).length,
    excludedGiftRefunds: (data.refunds ?? []).filter(
      refund => refundDestination(refund.destination) === 'gift',
    ).length,
  };
}

function isoDay(day: number) {
  return new Date(day * millisecondsPerDay).toISOString().slice(0, 10);
}

function calendarDay(value: string, dateFormatter: Intl.DateTimeFormat) {
  const isoDate = /^(\d{4}-\d{2}-\d{2})(?:T.+)?$/.exec(value)?.[1];
  if (!isoDate) return NaN;
  const day = Date.parse(isoDate) / millisecondsPerDay;
  if (!Number.isFinite(day) || isoDay(day) !== isoDate) return NaN;
  if (value === isoDate) return day;

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return NaN;
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return day;

  const parts = dateFormatter.formatToParts(timestamp);
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value;
  return (
    Date.parse(
      `${getPart('year')?.padStart(4, '0')}-${getPart('month')}-${getPart('day')}`,
    ) / millisecondsPerDay
  );
}

export function countUnmatchedAvailableAmazonOrders(
  data: AmazonMatchingData,
  notesIndex: AmazonNotesLookup,
  rows: readonly AmazonReviewRow[],
  currency: string,
  timeZone = 'UTC',
) {
  const dateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const suggested = new Set(
    rows.flatMap(row =>
      row.status === 'matched' || row.status === 'needs-review'
        ? row.options
            .filter(option => option.kind === 'purchase')
            .map(option => option.orderId)
        : [],
    ),
  );
  const available = new Set<string>();
  for (const order of collectOrders(data).values()) {
    if (
      !order.currency ||
      order.currency !== normalizeCurrency(currency) ||
      !(order.amount > 0) ||
      !Number.isSafeInteger(order.amount) ||
      notesIndex.purchaseOwners.get(order.orderId)?.size ||
      suggested.has(order.orderId) ||
      ![...order.orderDates, ...order.shipDates].some(date =>
        Number.isFinite(calendarDay(date, dateFormatter)),
      )
    ) {
      continue;
    }
    available.add(order.orderId);
  }
  return available.size;
}

export function matchAmazonTransactions(
  transactions: readonly AmazonTransaction[],
  data: AmazonMatchingData,
  notesIndex: AmazonNotesLookup,
  timeZone = 'UTC',
): AmazonReviewRow[] {
  const dateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const toDay = (date: string) => calendarDay(date, dateFormatter);
  const transactionsByDay = new Map<string, string[]>();
  const amazonTransactions = transactions.filter(
    transaction =>
      amazonPayee.test(transaction.payee.trim()) &&
      !('source' in data && transaction.amount > 0),
  );
  const transactionKey = (currency: string, amount: number, day: number) =>
    JSON.stringify([currency, amount, day]);
  for (const transaction of amazonTransactions) {
    if (notesIndex.attachedTransactionIds.has(transaction.id)) continue;
    const currency = normalizeCurrency(transaction.currency);
    const day = toDay(transaction.date);
    if (!currency || !Number.isFinite(day)) continue;
    const key = transactionKey(currency, transaction.amount, day);
    const ids = transactionsByDay.get(key) ?? [];
    ids.push(transaction.id);
    transactionsByDay.set(key, ids);
  }

  let candidateComparisons = 0;
  function findCandidates(currency: string, amount: number, dates: number[]) {
    const distances = new Map<string, { distance: number; day: number }>();
    for (const date of dates) {
      for (let delta = -matchWindow; delta <= matchWindow; delta++) {
        for (const id of transactionsByDay.get(
          transactionKey(currency, amount, date + delta),
        ) ?? []) {
          if (++candidateComparisons > maximumCandidateComparisons) {
            throw new RangeError('Too many Amazon match candidates');
          }
          const distance = Math.abs(delta);
          if (distance < (distances.get(id)?.distance ?? Infinity)) {
            distances.set(id, { distance, day: date });
          }
        }
      }
    }
    return distances;
  }

  type RowProposal = {
    option: AmazonReviewOption;
    reason?: AmazonReviewRow['reason'];
  };
  const proposalsByTransaction = new Map<string, RowProposal[]>();
  function propose(id: string, proposal: RowProposal) {
    const proposals = proposalsByTransaction.get(id) ?? [];
    proposals.push(proposal);
    proposalsByTransaction.set(id, proposals);
  }

  const orders = collectOrders(data);
  const orderOptions = [...orders.values()].flatMap(order => {
    const orderDays = [...order.orderDates].map(toDay).filter(Number.isFinite);
    const dates = [
      ...orderDays,
      ...[...order.shipDates].map(toDay).filter(Number.isFinite),
    ];
    if (
      !(order.amount > 0) ||
      !Number.isSafeInteger(order.amount) ||
      !dates.length
    ) {
      return [];
    }
    return [
      {
        orderId: order.orderId,
        amount: order.amount,
        date: isoDay(Math.min(...(orderDays.length ? orderDays : dates))),
        products: order.products,
        lineTotals: order.lineTotals,
        matchDates: [...new Set(dates)].map(isoDay),
        ...(order.unsegmentedProductText
          ? { unsegmentedProductText: order.unsegmentedProductText }
          : {}),
        currency: order.currency,
        kind: 'purchase',
      } satisfies AmazonReviewOption,
    ];
  });
  const availableOrdersByCurrency = new Map<string, AmazonReviewOption[]>();
  for (const option of orderOptions) {
    if (
      !option.currency ||
      notesIndex.purchaseOwners.get(option.orderId)?.size
    ) {
      continue;
    }
    const available = availableOrdersByCurrency.get(option.currency) ?? [];
    available.push(option);
    availableOrdersByCurrency.set(option.currency, available);
  }
  const purchases = [...orders.values()].flatMap(order => {
    if (order.amount <= 0 || !Number.isFinite(order.amount)) return [];
    if (notesIndex.purchaseOwners.get(order.orderId)?.size) return [];
    const orderDays = [...order.orderDates].map(toDay).filter(Number.isFinite);
    const dates = [
      ...new Set([
        ...orderDays,
        ...[...order.shipDates].map(toDay).filter(Number.isFinite),
      ]),
    ];
    if (!dates.length) return [];
    const candidates = findCandidates(order.currency, -order.amount, dates);
    if (!candidates.size) return [];
    return [
      {
        candidates,
        option: {
          orderId: order.orderId,
          amount: order.amount,
          date: isoDay(
            (orderDays.length ? orderDays : dates).reduce((min, day) =>
              Math.min(min, day),
            ),
          ),
          products: order.products,
          lineTotals: order.lineTotals,
          ...(order.unsegmentedProductText
            ? { unsegmentedProductText: order.unsegmentedProductText }
            : {}),
          currency: order.currency,
          kind: 'purchase',
        } satisfies AmazonReviewOption,
      },
    ];
  });

  const purchasesByTransaction = new Map<string, number>();
  const purchasesByOrderId = new Map<string, number>();
  for (const { candidates, option } of purchases) {
    for (const id of candidates.keys()) {
      purchasesByTransaction.set(id, (purchasesByTransaction.get(id) ?? 0) + 1);
    }
    purchasesByOrderId.set(
      option.orderId,
      (purchasesByOrderId.get(option.orderId) ?? 0) + 1,
    );
  }
  for (const { candidates, option } of purchases) {
    let nearestDistance = Infinity;
    let nearestCount = 0;
    let hasConflict = (purchasesByOrderId.get(option.orderId) ?? 0) > 1;
    for (const [id, { distance }] of candidates) {
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestCount = 0;
      }
      if (distance === nearestDistance) nearestCount++;
      if ((purchasesByTransaction.get(id) ?? 0) > 1) hasConflict = true;
    }
    for (const [id, { distance, day }] of candidates) {
      const sharedCharge = (purchasesByTransaction.get(id) ?? 0) > 1;
      if (!sharedCharge && distance !== nearestDistance) continue;
      const reason = hasConflict
        ? 'purchase-conflict'
        : nearestCount > 1
          ? 'purchase-date-tie'
          : undefined;
      propose(id, {
        option: {
          ...option,
          qualifyingDate: isoDay(day),
          dateGapDays: distance,
        },
        reason,
      });
    }
  }

  const unsupportedRefundCurrencies = new Set<string>();
  const refunds = new Map<
    string,
    {
      currency: string;
      day: number;
      option: AmazonReviewOption;
      count: number;
      knownBankDestination: boolean;
    }
  >();
  for (const refund of 'source' in data ? [] : (data.refunds ?? [])) {
    const destination = refundDestination(refund.destination);
    const day = toDay(refund.date);
    const currency = normalizeCurrency(refund.currency);
    const amount = readMinorUnits(refund.amount, currency);
    if (
      destination === 'gift' ||
      !currency ||
      !Number.isFinite(day) ||
      !(amount > 0)
    ) {
      continue;
    }
    if (getDecimalPlaces(currency) !== 2) {
      unsupportedRefundCurrencies.add(currency);
      continue;
    }
    const refundDate = refund.date.slice(0, 10);
    const key = amazonRefundKey(refund.orderId, {
      date: refundDate,
      currency,
      amount,
    });
    const existing = refunds.get(key);
    if (existing) {
      existing.count++;
      if (destination !== 'bank') existing.option.unknownDestination = true;
      continue;
    }
    refunds.set(key, {
      currency,
      day,
      option: {
        orderId: refund.orderId,
        amount,
        date: isoDay(day),
        refundDate,
        products:
          orders.get(JSON.stringify([refund.orderId, currency]))?.products ??
          [],
        currency,
        kind: 'refund',
        unknownDestination: destination !== 'bank',
      },
      count: 1,
      knownBankDestination: destination === 'bank',
    });
  }
  const unavailableRefundTransactions = new Map<
    string,
    'already-attached-refund' | 'unidentified-refund'
  >();
  for (const {
    currency,
    day,
    option,
    count,
    knownBankDestination,
  } of refunds.values()) {
    const unresolved = notesIndex.unresolvedRefundOrderIds?.has(option.orderId);
    const owned = notesIndex.refundOwners?.get(
      amazonRefundKey(option.orderId, {
        date: option.refundDate!,
        currency,
        amount: option.amount,
      }),
    )?.size;
    const candidates = findCandidates(currency, option.amount, [day]);
    if (unresolved || owned) {
      for (const id of candidates.keys()) {
        unavailableRefundTransactions.set(
          id,
          unresolved ? 'unidentified-refund' : 'already-attached-refund',
        );
      }
      continue;
    }
    const reason =
      count > 1
        ? 'duplicate-refund'
        : candidates.size > 1
          ? 'refund-conflict'
          : !knownBankDestination
            ? 'unknown-refund-destination'
            : undefined;
    for (const id of candidates.keys()) propose(id, { option, reason });
  }

  return amazonTransactions.map(
    ({ id, date, payee, account, amount, currency, snapshot }) => {
      const row = { id, date, payee, account, amount, currency, snapshot };
      if (notesIndex.attachedTransactionIds.has(id)) {
        const currentNotes = notesIndex.notesByTransaction?.get(id);
        const parsed = parseAmazonNotes(currentNotes);
        if (parsed.status !== 'attached') {
          return {
            ...row,
            status: 'previously-attached',
            options: [],
            attachment: { status: 'malformed' },
          };
        }
        const existingOwners = notesIndex.purchaseOwners.get(
          parsed.block.orderId,
        );
        const ownerConflict =
          parsed.block.kind === 'purchase' &&
          existingOwners &&
          [...existingOwners].some(owner => owner !== id);
        const matchingRefunds = [...refunds.values()]
          .filter(refund => refund.count === 1)
          .map(refund => refund.option)
          .filter(
            candidate =>
              candidate.orderId === parsed.block.orderId &&
              !!parsed.block.refundIdentity &&
              !!candidate.refundDate &&
              amazonRefundKey(candidate.orderId, {
                date: candidate.refundDate,
                currency: candidate.currency!,
                amount: candidate.amount,
              }) ===
                amazonRefundKey(
                  parsed.block.orderId,
                  parsed.block.refundIdentity,
                ) &&
              !notesIndex.unresolvedRefundOrderIds?.has(candidate.orderId) &&
              ![
                ...(notesIndex.refundOwners?.get(
                  amazonRefundKey(
                    candidate.orderId,
                    parsed.block.refundIdentity,
                  ),
                ) ?? []),
              ].some(owner => owner !== id) &&
              candidate.currency === normalizeCurrency(currency) &&
              candidate.amount === amount &&
              Math.abs(toDay(candidate.date) - toDay(date)) <= matchWindow,
          );
        const option = ownerConflict
          ? undefined
          : parsed.block.kind === 'purchase' && amount < 0
            ? orderOptions.find(
                candidate =>
                  candidate.orderId === parsed.block.orderId &&
                  candidate.currency === normalizeCurrency(currency),
              )
            : parsed.block.kind === 'refund' &&
                amount > 0 &&
                matchingRefunds.length === 1
              ? matchingRefunds[0]
              : undefined;
        const details =
          !('source' in data) && option
            ? option.kind === 'purchase'
              ? {
                  kind: 'purchase' as const,
                  orderId: option.orderId,
                  items: option.products.map((productName, index) => ({
                    productName,
                    lineTotal: formatNoteAmount(
                      option.lineTotals?.[index] ?? '',
                      currency,
                    ),
                  })),
                }
              : {
                  kind: 'refund' as const,
                  orderId: option.orderId,
                  refundAmount: formatMinorAmount(option.amount, currency),
                  originalItems: option.products,
                  identity: {
                    date: option.refundDate!,
                    currency: option.currency!,
                    amount: option.amount,
                  },
                }
            : undefined;
        const unsafeZipReplacement =
          details?.kind === 'purchase' &&
          !canReplaceAmazonPurchaseWithZip(currentNotes, details.orderId);
        const update = unsafeZipReplacement
          ? undefined
          : details
            ? planAmazonNoteUpdate(currentNotes, details)
            : 'source' in data && option?.kind === 'purchase'
              ? planAmazonPdfNotePreview(currentNotes, {
                  orderId: option.orderId,
                  productText: amazonReviewProductText(option),
                })
              : undefined;
        const status =
          update?.status === 'identical'
            ? 'identical'
            : update?.status === 'replace'
              ? 'different'
              : 'unavailable';
        const proposed =
          update?.status === 'replace'
            ? parseAmazonNotes(update.notes)
            : undefined;
        return {
          ...row,
          status: 'previously-attached',
          options: option ? [option] : [],
          attachment: {
            status,
            current: parsed.block.text,
            proposed:
              proposed?.status === 'attached' ? proposed.block.text : undefined,
            option,
            ...(unsafeZipReplacement ? { unsafeZipReplacement: true } : {}),
            ...(update?.status === 'blocked'
              ? { pdfBlockReason: update.reason }
              : {}),
          },
        };
      }
      const proposals = proposalsByTransaction.get(id) ?? [];
      if (!proposals.length) {
        return {
          ...row,
          options: [],
          status: 'unmatched',
          manualOptions:
            amount < 0
              ? (availableOrdersByCurrency.get(normalizeCurrency(currency)) ??
                [])
              : [],
          reason:
            amount < 0
              ? 'no-eligible-purchase'
              : amount > 0
                ? (unavailableRefundTransactions.get(id) ??
                  (unsupportedRefundCurrencies.has(normalizeCurrency(currency))
                    ? 'unsupported-refund-currency'
                    : 'no-eligible-refund'))
                : 'zero-amount',
        };
      }
      const reason =
        proposals.length > 1 && amount > 0
          ? 'refund-conflict'
          : proposals[0].reason;
      return {
        ...row,
        options: proposals.map(proposal => proposal.option),
        ...(amount < 0
          ? {
              manualOptions:
                availableOrdersByCurrency.get(normalizeCurrency(currency)) ??
                [],
            }
          : {}),
        status: reason ? 'needs-review' : 'matched',
        ...(reason ? { reason } : {}),
      };
    },
  );
}

function formatMinorAmount(amount: number, currency: string) {
  const decimalPlaces = getDecimalPlaces(currency);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: decimalPlaces,
    maximumFractionDigits: decimalPlaces,
  }).format(amount / 10 ** getDecimalPlaces(currency));
}

function formatNoteAmount(amount: string, currency: string) {
  const minor = readMinorUnits(amount, currency);
  return Number.isSafeInteger(minor) ? formatMinorAmount(minor, currency) : '';
}
