import { getDecimalPlaces } from '@actual-app/core/shared/currencies';

import type { AmazonExport } from './amazon-export';

type AmazonTransaction = {
  id: string;
  date: string;
  payee: string;
  account: string;
  amount: number;
  currency: string;
};

type AmazonNotesLookup = {
  purchaseOwners: ReadonlyMap<string, ReadonlySet<string>>;
  attachedTransactionIds: ReadonlySet<string>;
};

export type AmazonReviewOption = {
  orderId: string;
  products: readonly string[];
  amount: number;
  date: string;
  kind: 'purchase' | 'refund';
};

export type AmazonReviewRow = AmazonTransaction & {
  status: 'matched' | 'needs-review' | 'unmatched' | 'previously-attached';
  options: readonly AmazonReviewOption[];
  reason?:
    | 'purchase-conflict'
    | 'purchase-date-tie'
    | 'refund-conflict'
    | 'duplicate-refund'
    | 'unknown-refund-destination'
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
  const decimalPlaces = getDecimalPlaces(currency);
  const parts = /^(-?\d+)(?:\.(\d+))?$/.exec(value);
  if (!parts) return NaN;
  const fraction = (parts[2] ?? '').replace(/0+$/, '');
  if (fraction.length > decimalPlaces) return NaN;
  const amount = Number(parts[1] + fraction.padEnd(decimalPlaces, '0'));
  return Number.isSafeInteger(amount) ? amount : NaN;
}

function collectOrders(data: AmazonExport) {
  const orders = new Map<
    string,
    {
      orderId: string;
      currency: string;
      products: string[];
      amount: number;
      orderDates: Set<string>;
      shipDates: Set<string>;
    }
  >();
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
        orderDates: new Set(),
        shipDates: new Set(),
      };
      orders.set(key, order);
    }
    order.amount += readMinorUnits(item.total, currency);
    if (!Number.isSafeInteger(order.amount)) order.amount = NaN;
    order.products.push(item.productName);
    order.orderDates.add(item.orderDate);
    order.shipDates.add(item.shipDate);
  }
  return orders;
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

export function matchAmazonTransactions(
  transactions: readonly AmazonTransaction[],
  data: AmazonExport,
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
  const amazonTransactions = transactions.filter(transaction =>
    amazonPayee.test(transaction.payee.trim()),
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
    const distances = new Map<string, number>();
    for (const date of dates) {
      for (let delta = -matchWindow; delta <= matchWindow; delta++) {
        for (const id of transactionsByDay.get(
          transactionKey(currency, amount, date + delta),
        ) ?? []) {
          if (++candidateComparisons > maximumCandidateComparisons) {
            throw new RangeError('Too many Amazon match candidates');
          }
          const distance = Math.abs(delta);
          if (distance < (distances.get(id) ?? Infinity)) {
            distances.set(id, distance);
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
    for (const [id, distance] of candidates) {
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestCount = 0;
      }
      if (distance === nearestDistance) nearestCount++;
      if ((purchasesByTransaction.get(id) ?? 0) > 1) hasConflict = true;
    }
    for (const [id, distance] of candidates) {
      const sharedCharge = (purchasesByTransaction.get(id) ?? 0) > 1;
      if (!sharedCharge && distance !== nearestDistance) continue;
      const reason = hasConflict
        ? 'purchase-conflict'
        : nearestCount > 1
          ? 'purchase-date-tie'
          : undefined;
      propose(id, { option, reason });
    }
  }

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
  for (const refund of data.refunds ?? []) {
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
    const key = JSON.stringify([refund.orderId, currency, amount, day]);
    const existing = refunds.get(key);
    if (existing) {
      existing.count++;
      continue;
    }
    refunds.set(key, {
      currency,
      day,
      option: {
        orderId: refund.orderId,
        amount,
        date: isoDay(day),
        products:
          orders.get(JSON.stringify([refund.orderId, currency]))?.products ??
          [],
        kind: 'refund',
      },
      count: 1,
      knownBankDestination: destination === 'bank',
    });
  }
  for (const {
    currency,
    day,
    option,
    count,
    knownBankDestination,
  } of refunds.values()) {
    const candidates = findCandidates(currency, option.amount, [day]);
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
    ({ id, date, payee, account, amount, currency }) => {
      const row = { id, date, payee, account, amount, currency };
      if (notesIndex.attachedTransactionIds.has(id)) {
        return { ...row, status: 'previously-attached', options: [] };
      }
      const proposals = proposalsByTransaction.get(id) ?? [];
      if (!proposals.length) {
        return {
          ...row,
          options: [],
          status: 'unmatched',
          reason:
            amount < 0
              ? 'no-eligible-purchase'
              : amount > 0
                ? 'no-eligible-refund'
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
        status: reason ? 'needs-review' : 'matched',
        ...(reason ? { reason } : {}),
      };
    },
  );
}
