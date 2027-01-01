import { currencies } from '@actual-app/core/shared/currencies';

import type { AmazonPdfOrderObservation } from './amazon-pdf-geometry';

export const MAX_AMAZON_PDF_OBSERVATIONS = 5000;

export function reconcileAmazonPdfOrders(
  observations: readonly AmazonPdfOrderObservation[],
  currency: string,
) {
  const selectedCurrency =
    currency && currencies.find(item => item.code === currency);
  if (!selectedCurrency) throw new Error('Choose a supported currency');
  if (observations.length > MAX_AMAZON_PDF_OBSERVATIONS) {
    throw new Error('Too many PDF order observations');
  }

  const groups = new Map<string, AmazonPdfOrderObservation[]>();
  for (const observation of observations) {
    const group = groups.get(observation.orderId) ?? [];
    group.push(observation);
    groups.set(observation.orderId, group);
  }

  const orders: Array<AmazonPdfOrderObservation & { currency: string }> = [];
  const conflictingOrderIds: string[] = [];
  let duplicateCount = 0;
  let skippedCount = 0;
  for (const [orderId, group] of groups) {
    const first = group[0];
    const signature = (item: AmazonPdfOrderObservation) =>
      JSON.stringify([item.status, item.date, item.total, item.products]);
    if (group.some(item => signature(item) !== signature(first))) {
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
      first.status !== 'valid' ||
      !first.date ||
      !first.products.length ||
      fraction.length > selectedCurrency.decimalPlaces ||
      !Number.isSafeInteger(minorAmount) ||
      minorAmount <= 0
    ) {
      skippedCount++;
      continue;
    }
    orders.push({ ...first, currency });
  }
  return { orders, conflictingOrderIds, duplicateCount, skippedCount };
}
