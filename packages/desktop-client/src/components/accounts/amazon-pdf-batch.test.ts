import { describe, expect, it } from 'vitest';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';

const purchase = {
  orderId: '000-0000000-0000001',
  date: '2000-02-29',
  total: '11.00',
  products: ['Synthetic item'],
  status: 'valid' as const,
};

const reviewable = {
  ...purchase,
  fileIndex: 4,
  products: ['Mug', 'Blue edition', 'Notebook'],
  status: 'invalid' as const,
  pendingTitleJoin: {
    prefix: 'Wireless headphones',
    fromPage: 2,
    productIndex: 1,
  },
};

describe('reconcileAmazonPdfOrders', () => {
  it('deduplicates identical observations without summing their totals', () => {
    const result = reconcileAmazonPdfOrders([purchase, purchase], 'USD');
    expect(result.orders).toEqual([{ ...purchase, currency: 'USD' }]);
    expect(result.duplicateCount).toBe(1);
    expect(result.conflictingOrderIds).toEqual([]);
  });

  it.each([
    { ...purchase, total: '12.00' },
    { ...purchase, date: '2000-02-28' },
    { ...purchase, products: ['Another item'] },
    { ...purchase, status: 'cancelled' as const },
    { ...purchase, status: 'invalid' as const, total: null },
  ])('quarantines conflicting observations in either order', conflicting => {
    for (const observations of [
      [purchase, conflicting],
      [conflicting, purchase],
    ]) {
      const result = reconcileAmazonPdfOrders(observations, 'USD');
      expect(result.orders).toEqual([]);
      expect(result.conflictingOrderIds).toEqual([purchase.orderId]);
    }
  });

  it('excludes cancelled, invalid and currency-incompatible totals', () => {
    const result = reconcileAmazonPdfOrders(
      [
        { ...purchase, orderId: 'cancelled', status: 'cancelled' },
        { ...purchase, orderId: 'invalid', status: 'invalid' },
        { ...purchase, orderId: 'fraction', total: '11.50' },
      ],
      'JPY',
    );
    expect(result.orders).toEqual([]);
    expect(result.skippedCount).toBe(3);
  });

  it('requires a recognized explicit currency', () => {
    expect(() => reconcileAmazonPdfOrders([purchase], '')).toThrow();
    expect(() => reconcileAmazonPdfOrders([purchase], 'ZZZ')).toThrow();
  });

  it('excludes a reviewable order until explicit confirmation and leaves the original unchanged', () => {
    const before = reconcileAmazonPdfOrders([reviewable], 'USD');
    expect(before.orders).toEqual([]);
    expect(before.skippedCount).toBe(1);
    expect(before.pendingTitleJoins).toEqual([
      {
        ...reviewable.pendingTitleJoin,
        fileIndex: 4,
        orderId: purchase.orderId,
        suffix: 'Blue edition',
      },
    ]);
    const after = before.confirmTitleJoin(before.pendingTitleJoins[0]);
    expect(after.orders).toEqual([
      {
        ...purchase,
        products: ['Mug', 'Wireless headphones Blue edition', 'Notebook'],
        currency: 'USD',
      },
    ]);
    expect(after.skippedCount).toBe(0);
    expect(after.pendingTitleJoins).toEqual([]);
    expect(reconcileAmazonPdfOrders([reviewable], 'USD').orders).toEqual([]);
    expect(reviewable.products).toEqual(['Mug', 'Blue edition', 'Notebook']);
  });

  it('rejects a cloned or stale candidate after rebuilding or confirming the batch', () => {
    const before = reconcileAmazonPdfOrders([reviewable], 'USD');
    const candidate = before.pendingTitleJoins[0];
    expect(() => before.confirmTitleJoin({ ...candidate })).toThrow();
    expect(() =>
      reconcileAmazonPdfOrders([reviewable], 'USD').confirmTitleJoin(candidate),
    ).toThrow();
    expect(() =>
      before.confirmTitleJoin(candidate).confirmTitleJoin(candidate),
    ).toThrow();
  });

  it('does not expose or silently confirm identical observations from two files', () => {
    const before = reconcileAmazonPdfOrders([reviewable], 'USD');
    const duplicate = { ...reviewable, fileIndex: 6 };
    const withDuplicate = reconcileAmazonPdfOrders(
      [reviewable, duplicate],
      'USD',
    );
    expect(withDuplicate.orders).toEqual([]);
    expect(withDuplicate.duplicateCount).toBe(1);
    expect(withDuplicate.skippedCount).toBe(1);
    expect(withDuplicate.pendingTitleJoins).toEqual([]);
    expect(() =>
      withDuplicate.confirmTitleJoin(before.pendingTitleJoins[0]),
    ).toThrow();
  });

  it.each([
    purchase,
    { ...purchase, status: 'cancelled' as const },
    { ...reviewable, pendingTitleJoin: undefined },
    {
      ...reviewable,
      pendingTitleJoin: {
        ...reviewable.pendingTitleJoin,
        prefix: 'Another title',
      },
    },
    {
      ...reviewable,
      pendingTitleJoin: { ...reviewable.pendingTitleJoin, fromPage: 3 },
    },
    {
      ...reviewable,
      pendingTitleJoin: { ...reviewable.pendingTitleJoin, productIndex: 0 },
    },
  ])('quarantines a different observation of the reviewable order', other => {
    for (const observations of [
      [reviewable, other],
      [other, reviewable],
    ]) {
      const result = reconcileAmazonPdfOrders(observations, 'USD');
      expect(result.orders).toEqual([]);
      expect(result.pendingTitleJoins).toEqual([]);
      expect(result.conflictingOrderIds).toEqual([purchase.orderId]);
    }
  });

  it.each([
    { date: null },
    { total: null },
    { total: '0.00' },
    { total: '-11.00' },
    { total: '90071992547409.92' },
    { pendingTitleJoin: { ...reviewable.pendingTitleJoin, productIndex: 3 } },
    { pendingTitleJoin: { ...reviewable.pendingTitleJoin, fromPage: 0 } },
  ])('never offers invalid fields for confirmation (%j)', fields => {
    const result = reconcileAmazonPdfOrders(
      [{ ...reviewable, ...fields }],
      'USD',
    );
    expect(result.orders).toEqual([]);
    expect(result.pendingTitleJoins).toEqual([]);
    expect(result.skippedCount).toBe(1);
  });

  it('does not offer a join for an amount incompatible with the selected currency', () => {
    const observation = { ...reviewable, total: '11.50' };
    const japaneseYen = reconcileAmazonPdfOrders([observation], 'JPY');
    expect(japaneseYen.orders).toEqual([]);
    expect(japaneseYen.pendingTitleJoins).toEqual([]);
    expect(japaneseYen.skippedCount).toBe(1);
    expect(
      reconcileAmazonPdfOrders([observation], 'USD').pendingTitleJoins,
    ).toHaveLength(1);
  });
});
