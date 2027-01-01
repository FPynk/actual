import { currencies } from '@actual-app/core/shared/currencies';

import { MAX_AMAZON_PDF_TITLE_FRAGMENT_LENGTH } from './amazon-pdf-geometry';
import type {
  AmazonPdfOrderObservation,
  PendingAmazonPdfTitleJoin,
} from './amazon-pdf-geometry';

export const MAX_AMAZON_PDF_OBSERVATIONS = 5000;

type SourcedObservation = AmazonPdfOrderObservation & { fileIndex?: number };

type AmazonPdfTitleJoinCandidate = Readonly<
  PendingAmazonPdfTitleJoin & {
    fileIndex: number;
    orderId: string;
    suffix: string;
  }
>;

type AmazonPdfReconciliation = {
  orders: Array<AmazonPdfOrderObservation & { currency: string }>;
  conflictingOrderIds: string[];
  duplicateCount: number;
  skippedCount: number;
  pendingTitleJoins: readonly AmazonPdfTitleJoinCandidate[];
  confirmTitleJoin: (
    candidate: AmazonPdfTitleJoinCandidate,
  ) => AmazonPdfReconciliation;
};

function signature(item: AmazonPdfOrderObservation) {
  const join = item.pendingTitleJoin;
  return JSON.stringify([
    item.status,
    item.date,
    item.total,
    item.products,
    join ? [join.fromPage, join.productIndex, join.prefix] : null,
  ]);
}

function getTitleJoinCandidate(
  observation: SourcedObservation,
): AmazonPdfTitleJoinCandidate | undefined {
  const {
    date,
    fileIndex = 0,
    orderId,
    pendingTitleJoin,
    products,
    status,
  } = observation;
  if (status !== 'invalid' || !date || !pendingTitleJoin) return;
  const { fromPage, productIndex, prefix } = pendingTitleJoin;
  const suffix = products[productIndex];
  const isBoundedFragment = (text: string | undefined) =>
    !!text?.trim() && text.length <= MAX_AMAZON_PDF_TITLE_FRAGMENT_LENGTH;
  if (
    !Number.isSafeInteger(fromPage) ||
    fromPage < 1 ||
    !Number.isSafeInteger(productIndex) ||
    productIndex < 0 ||
    !isBoundedFragment(prefix) ||
    !isBoundedFragment(suffix)
  ) {
    return;
  }
  return Object.freeze({
    fileIndex,
    orderId,
    fromPage,
    productIndex,
    prefix,
    suffix,
  });
}

export function reconcileAmazonPdfOrders(
  observations: readonly SourcedObservation[],
  currency: string,
): AmazonPdfReconciliation {
  const selectedCurrency =
    currency && currencies.find(item => item.code === currency);
  if (!selectedCurrency) throw new Error('Choose a supported currency');
  if (observations.length > MAX_AMAZON_PDF_OBSERVATIONS) {
    throw new Error('Too many PDF order observations');
  }

  const groups = new Map<string, SourcedObservation[]>();
  for (const observation of observations) {
    const group = groups.get(observation.orderId) ?? [];
    group.push(observation);
    groups.set(observation.orderId, group);
  }

  const orders: Array<AmazonPdfOrderObservation & { currency: string }> = [];
  const conflictingOrderIds: string[] = [];
  const pendingTitleJoins = new Map<AmazonPdfTitleJoinCandidate, string>();
  let duplicateCount = 0;
  let skippedCount = 0;
  for (const [orderId, group] of groups) {
    const first = group[0];
    const firstSignature = signature(first);
    if (group.some(item => signature(item) !== firstSignature)) {
      conflictingOrderIds.push(orderId);
      continue;
    }
    duplicateCount += group.length - 1;
    const match = first.total?.match(/^(\d+)(?:\.(\d+))?$/);
    const fraction = (match?.[2] ?? '').replace(/0+$/, '');
    const minorAmount = match
      ? Number(match[1] + fraction.padEnd(selectedCurrency.decimalPlaces, '0'))
      : NaN;
    if (
      !first.date ||
      !first.products.length ||
      fraction.length > selectedCurrency.decimalPlaces ||
      !Number.isSafeInteger(minorAmount) ||
      minorAmount <= 0
    ) {
      skippedCount++;
      continue;
    }
    if (first.status !== 'valid') {
      skippedCount++;
      // Single confirmation must not rewrite an independently imported copy.
      const candidate = group.length === 1 && getTitleJoinCandidate(first);
      if (candidate) pendingTitleJoins.set(candidate, firstSignature);
      continue;
    }
    orders.push({
      orderId,
      date: first.date,
      total: first.total,
      products: first.products,
      status: first.status,
      currency,
    });
  }
  return {
    orders,
    conflictingOrderIds,
    duplicateCount,
    skippedCount,
    pendingTitleJoins: [...pendingTitleJoins.keys()],
    confirmTitleJoin(candidate) {
      const approvedSignature = pendingTitleJoins.get(candidate);
      if (!approvedSignature) throw new Error('Title review is not available');
      const [original, duplicate] = observations.filter(
        item => item.orderId === candidate.orderId,
      );
      if (
        !original ||
        duplicate ||
        (original.fileIndex ?? 0) !== candidate.fileIndex ||
        signature(original) !== approvedSignature
      ) {
        throw new Error('Title review is not available');
      }
      const confirmed: SourcedObservation = {
        orderId: original.orderId,
        date: original.date,
        total: original.total,
        products: original.products.map((product, index) =>
          index === candidate.productIndex
            ? `${candidate.prefix} ${product}`
            : product,
        ),
        status: 'valid',
        fileIndex: original.fileIndex,
      };
      return reconcileAmazonPdfOrders(
        observations.map(item => (item === original ? confirmed : item)),
        currency,
      );
    },
  };
}
