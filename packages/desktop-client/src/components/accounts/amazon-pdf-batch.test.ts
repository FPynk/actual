import { describe, expect, it } from 'vitest';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';

const purchase = {
  orderId: '000-0000000-0000001',
  date: '2000-02-29',
  total: '11.00',
  products: ['Synthetic item'],
  status: 'valid' as const,
};

const firstPair = {
  before: 'Wireless headphones',
  after: 'Blue edition',
  productIndex: 1,
};
const secondPair = {
  before: 'Synthetic pencil',
  after: 'Hard graphite',
  productIndex: 2,
};
const withUnsegmentedText = {
  ...purchase,
  products: ['Mug', 'Notebook'],
  unsegmentedProductText: [firstPair, secondPair],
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

  it('keeps an order with only unsegmented product text available for matching', () => {
    const observation = {
      ...withUnsegmentedText,
      products: [],
      unsegmentedProductText: [
        { ...firstPair, productIndex: 0 },
        { ...secondPair, productIndex: 0 },
      ],
    };
    const result = reconcileAmazonPdfOrders([observation], 'USD');
    expect(result.orders).toEqual([
      {
        ...purchase,
        products: [
          'Wireless headphones',
          'Blue edition',
          'Synthetic pencil',
          'Hard graphite',
        ],
        hasUnsegmentedProductText: true,
        currency: 'USD',
      },
    ]);
    expect(result.skippedCount).toBe(0);
  });

  it('deduplicates unsegmented product text without modifying the order total or text', () => {
    const result = reconcileAmazonPdfOrders(
      [withUnsegmentedText, withUnsegmentedText],
      'USD',
    );
    expect(result.orders).toEqual([
      {
        ...purchase,
        products: [
          'Mug',
          'Wireless headphones',
          'Blue edition',
          'Notebook',
          'Synthetic pencil',
          'Hard graphite',
        ],
        hasUnsegmentedProductText: true,
        currency: 'USD',
      },
    ]);
    expect(result.duplicateCount).toBe(1);
    expect(result.skippedCount).toBe(0);
  });

  it('does not deduplicate differently ordered pairs at the same position', () => {
    const adjacent = { ...secondPair, productIndex: firstPair.productIndex };
    const result = reconcileAmazonPdfOrders(
      [
        {
          ...withUnsegmentedText,
          unsegmentedProductText: [firstPair, adjacent],
        },
        {
          ...withUnsegmentedText,
          unsegmentedProductText: [adjacent, firstPair],
        },
      ],
      'USD',
    );
    expect(result.orders).toEqual([]);
    expect(result.conflictingOrderIds).toEqual([purchase.orderId]);
  });

  it('quarantines equal visible text with different page-break boundaries', () => {
    const first = {
      ...purchase,
      products: ['Kettle'],
      unsegmentedProductText: [
        { before: 'Mug', after: 'Blue', productIndex: 0 },
      ],
    };
    const second = {
      ...purchase,
      products: ['Mug'],
      unsegmentedProductText: [
        { before: 'Blue', after: 'Kettle', productIndex: 1 },
      ],
    };
    for (const observations of [
      [first, second],
      [second, first],
    ]) {
      const result = reconcileAmazonPdfOrders(observations, 'USD');
      expect(result.orders).toEqual([]);
      expect(result.conflictingOrderIds).toEqual([purchase.orderId]);
    }
  });

  it('normalizes an explicit equal before position but preserves a different before position', () => {
    const copies = [
      withUnsegmentedText,
      {
        ...withUnsegmentedText,
        unsegmentedProductText: [
          { ...firstPair, beforeProductIndex: 1 },
          secondPair,
        ],
      },
    ];
    expect(reconcileAmazonPdfOrders(copies, 'USD').duplicateCount).toBe(1);
    const different = {
      ...withUnsegmentedText,
      unsegmentedProductText: [
        { ...firstPair, beforeProductIndex: 0 },
        secondPair,
      ],
    };
    expect(reconcileAmazonPdfOrders([different], 'USD').orders).toEqual([
      {
        ...purchase,
        products: [
          'Wireless headphones',
          'Mug',
          'Blue edition',
          'Notebook',
          'Synthetic pencil',
          'Hard graphite',
        ],
        hasUnsegmentedProductText: true,
        currency: 'USD',
      },
    ]);
    expect(
      reconcileAmazonPdfOrders([withUnsegmentedText, different], 'USD')
        .conflictingOrderIds,
    ).toEqual([purchase.orderId]);
  });

  it.each([
    { ...purchase, status: 'cancelled' as const },
    { ...withUnsegmentedText, unsegmentedProductText: undefined },
    {
      ...withUnsegmentedText,
      unsegmentedProductText: [
        { ...firstPair, before: 'Another title' },
        secondPair,
      ],
    },
    {
      ...withUnsegmentedText,
      unsegmentedProductText: [
        firstPair,
        { ...secondPair, after: 'Another edition' },
      ],
    },
    {
      ...withUnsegmentedText,
      unsegmentedProductText: [{ ...firstPair, productIndex: 0 }, secondPair],
    },
    { ...withUnsegmentedText, unsegmentedProductText: [firstPair] },
  ])('quarantines discrepancies involving unsegmented text', other => {
    for (const observations of [
      [withUnsegmentedText, other],
      [other, withUnsegmentedText],
    ]) {
      const result = reconcileAmazonPdfOrders(observations, 'USD');
      expect(result.orders).toEqual([]);
      expect(result.conflictingOrderIds).toEqual([purchase.orderId]);
    }
  });

  it.each([
    { date: null },
    { date: '2000-02-31' },
    { total: null },
    { total: '0.00' },
    { total: '-11.00' },
    { total: '90071992547409.92' },
    { products: [''] },
    { unsegmentedProductText: [] },
    {
      unsegmentedProductText: [
        { ...firstPair, beforeProductIndex: 2 },
        secondPair,
      ],
    },
    {
      unsegmentedProductText: [
        { ...firstPair, beforeProductIndex: -1 },
        secondPair,
      ],
    },
    {
      unsegmentedProductText: [
        firstPair,
        { ...secondPair, beforeProductIndex: 0 },
      ],
    },
    { unsegmentedProductText: [secondPair, firstPair] },
    { unsegmentedProductText: [firstPair, { ...secondPair, productIndex: 3 }] },
    { unsegmentedProductText: [{ ...firstPair, before: '' }, secondPair] },
    { unsegmentedProductText: [firstPair, { ...secondPair, after: '   ' }] },
  ])('excludes unsegmented observations with invalid fields (%j)', fields => {
    const result = reconcileAmazonPdfOrders(
      [{ ...withUnsegmentedText, ...fields }],
      'USD',
    );
    expect(result.orders).toEqual([]);
    expect(result.skippedCount).toBe(1);
  });

  it('excludes unsegmented orders with a currency-incompatible amount', () => {
    const observation = { ...withUnsegmentedText, total: '11.50' };
    const japaneseYen = reconcileAmazonPdfOrders([observation], 'JPY');
    expect(japaneseYen.orders).toEqual([]);
    expect(japaneseYen.skippedCount).toBe(1);
    expect(reconcileAmazonPdfOrders([observation], 'USD').orders).toHaveLength(
      1,
    );
  });
});
