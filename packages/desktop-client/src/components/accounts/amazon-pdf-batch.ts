import { currencies } from '@actual-app/core/shared/currencies';

import type { AmazonPdfOrderObservation } from './amazon-pdf-geometry';
import { amazonReviewProductText } from './amazon-review-product-text';

export const MAX_AMAZON_PDF_OBSERVATIONS = 5000;

type ValidAmazonPdfOrder = Extract<
  AmazonPdfOrderObservation,
  { status: 'valid' }
>;

function signature(item: AmazonPdfOrderObservation) {
  const text = item.unsegmentedProductText;
  return JSON.stringify([
    item.status,
    item.date,
    item.total,
    item.products,
    text?.map(({ beforeProductIndex, productIndex, before, after }) => [
      beforeProductIndex ?? productIndex,
      productIndex,
      before,
      after,
    ]) ?? null,
  ]);
}

function isValidOrderDate(date: string | null) {
  if (!date || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date
  );
}

function hasValidProductText({
  products,
  unsegmentedProductText,
}: ValidAmazonPdfOrder) {
  if (products.some(product => !product.trim())) return false;
  if (!unsegmentedProductText) return products.length > 0;
  return (
    unsegmentedProductText.length > 0 &&
    unsegmentedProductText.every(
      (
        { productIndex, beforeProductIndex = productIndex, before, after },
        index,
      ) =>
        Number.isSafeInteger(productIndex) &&
        Number.isSafeInteger(beforeProductIndex) &&
        beforeProductIndex >= 0 &&
        beforeProductIndex <= productIndex &&
        productIndex <= products.length &&
        (index === 0 ||
          beforeProductIndex >=
            unsegmentedProductText[index - 1].productIndex) &&
        before.trim().length > 0 &&
        after.trim().length > 0,
    )
  );
}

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

  const orders: Array<
    Omit<ValidAmazonPdfOrder, 'unsegmentedProductText'> & {
      currency: string;
      hasUnsegmentedProductText?: true;
    }
  > = [];
  const conflictingOrderIds: string[] = [];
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
      first.status !== 'valid' ||
      !isValidOrderDate(first.date) ||
      !hasValidProductText(first) ||
      fraction.length > selectedCurrency.decimalPlaces ||
      !Number.isSafeInteger(minorAmount) ||
      minorAmount <= 0
    ) {
      skippedCount++;
      continue;
    }
    const { unsegmentedProductText, ...order } = first;
    orders.push({
      ...order,
      products: amazonReviewProductText(first),
      currency,
      ...(unsegmentedProductText ? { hasUnsegmentedProductText: true } : {}),
    });
  }
  return { orders, conflictingOrderIds, duplicateCount, skippedCount };
}
