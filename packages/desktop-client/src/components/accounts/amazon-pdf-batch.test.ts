import { describe, expect, it } from 'vitest';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';

const purchase = {
  orderId: '000-0000000-0000001',
  date: '2000-02-29',
  total: '11.00',
  products: ['Synthetic item'],
  status: 'valid' as const,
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
});
