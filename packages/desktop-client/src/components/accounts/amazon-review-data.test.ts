import { q } from '@actual-app/core/shared/query';
import { expect, test, vi } from 'vitest';

import * as queries from '#queries/aqlQuery';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';
import { findAmazonRegisterMatches } from './amazon-review-data';

test('passes reconciled PDF orders through scoped register matching', async () => {
  const read = vi
    .spyOn(queries, 'aqlQuery')
    .mockResolvedValueOnce({
      data: [
        {
          id: 'synthetic-charge',
          date: '2026-12-02',
          amount: -5311,
          payeeName: 'Amazon',
          accountName: 'Example',
          account: 'example-account',
          payee: 'example-payee',
          notes: null,
        },
      ],
      dependencies: [],
    })
    .mockResolvedValueOnce({ data: [], dependencies: [] });
  try {
    const result = await findAmazonRegisterMatches({
      scope: q('transactions'),
      selectedIds: [],
      currency: 'USD',
      signal: new AbortController().signal,
      data: {
        source: 'pdf',
        ...reconcileAmazonPdfOrders(
          [
            {
              status: 'valid',
              orderId: '111-1234567-1234567',
              date: '2026-11-29',
              total: '53.11',
              products: ['Synthetic item'],
            },
          ],
          'USD',
        ),
      },
    });
    expect(result.unmatchedAvailableOrderCount).toBe(0);
    expect(result.rows).toMatchObject([
      {
        id: 'synthetic-charge',
        status: 'matched',
        options: [
          {
            qualifyingDate: '2026-11-29',
            dateGapDays: 3,
            products: ['Synthetic item'],
          },
        ],
      },
    ]);
  } finally {
    read.mockRestore();
  }
});

test('matches a yen PDF order against Actual fixed-hundredths register amounts', async () => {
  const read = vi
    .spyOn(queries, 'aqlQuery')
    .mockResolvedValueOnce({
      data: [
        {
          id: 'correct',
          date: '2026-12-02',
          amount: -500000,
          payeeName: 'Amazon',
          accountName: 'Example',
          account: 'example-account',
          payee: 'example-payee',
          notes: null,
        },
        {
          id: 'smaller',
          date: '2026-12-02',
          amount: -5000,
          payeeName: 'Amazon',
          accountName: 'Example',
          account: 'example-account',
          payee: 'example-payee',
          notes: null,
        },
      ],
      dependencies: [],
    })
    .mockResolvedValueOnce({ data: [], dependencies: [] });
  try {
    const result = await findAmazonRegisterMatches({
      scope: q('transactions'),
      selectedIds: [],
      currency: 'JPY',
      signal: new AbortController().signal,
      data: {
        source: 'pdf',
        ...reconcileAmazonPdfOrders(
          [
            {
              status: 'valid',
              orderId: '111-1234567-1234567',
              date: '2026-12-02',
              total: '5000',
              products: ['Synthetic item'],
            },
          ],
          'JPY',
        ),
      },
    });
    expect(result.rows[0]).toMatchObject({
      id: 'correct',
      status: 'matched',
      amount: -500000,
      options: [{ amount: 500000 }],
    });
    expect(result.rows[1]).toMatchObject({
      id: 'smaller',
      status: 'unmatched',
    });
  } finally {
    read.mockRestore();
  }
});

test('queries checked rows without expanding a checked split child into its parent', async () => {
  const read = vi.spyOn(queries, 'aqlQuery').mockResolvedValue({
    data: [],
    dependencies: [],
  });
  try {
    const matches = await findAmazonRegisterMatches({
      scope: q('transactions').options({ splits: 'grouped' }),
      selectedIds: ['child-only'],
      currency: 'USD',
      signal: new AbortController().signal,
      data: {
        orderItems: [],
        refunds: null,
        hasDestinations: false,
        skipped: { cancelled: 0, zeroQuantity: 0, refunds: 0 },
      },
    });
    const registerRead = read.mock.calls[0]?.[0]?.serialize();
    expect(registerRead?.tableOptions.splits).toBe('none');
    expect(registerRead?.filterExpressions).toEqual([
      { id: { $oneof: ['child-only'] } },
    ]);
    expect(matches).toEqual({ rows: [], unmatchedAvailableOrderCount: 0 });
  } finally {
    read.mockRestore();
  }
});
