import { buildAmazonNotesIndex } from '@actual-app/core/shared/amazon-notes';
import { describe, expect, it } from 'vitest';

import type { AmazonExport } from './amazon-export';
import {
  countUnmatchedAvailableAmazonOrders,
  matchAmazonTransactions,
  summarizeAmazonExport,
} from './amazon-matcher';
import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';

const emptyNotes = {
  purchaseOwners: new Map(),
  attachedTransactionIds: new Set<string>(),
};

function transaction(id: string, fields = {}) {
  return {
    id,
    date: '2026-12-01',
    payee: 'Amazon',
    account: 'visa',
    amount: -5311,
    currency: 'USD',
    ...fields,
  };
}

function item(fields: Partial<AmazonExport['orderItems'][number]> = {}) {
  return {
    orderId: 'order-1',
    currency: 'USD',
    productName: 'Water pitcher',
    total: '53.11',
    orderDate: '2026-11-29',
    shipDate: '2026-12-01',
    ...fields,
  };
}

function refund(
  fields: Partial<NonNullable<AmazonExport['refunds']>[number]> = {},
) {
  return {
    orderId: 'order-1',
    currency: 'USD',
    amount: '12.98',
    date: '2026-12-09',
    destination: 'CreditCard',
    ...fields,
  };
}

function amazonExport(
  orderItems: AmazonExport['orderItems'],
  refunds: AmazonExport['refunds'] = null,
): AmazonExport {
  return {
    orderItems,
    refunds,
    hasDestinations: refunds !== null,
    skipped: { cancelled: 0, zeroQuantity: 0, refunds: 0 },
  };
}

describe('matchAmazonTransactions', () => {
  it('excludes malformed orders from suggestions, manual candidates and available counts', () => {
    const data = amazonExport([
      item({ orderId: '?', total: '53.11' }),
      item({ orderId: 'empty', productName: '', total: '53.11' }),
    ]);
    const rows = matchAmazonTransactions(
      [transaction('charge')],
      data,
      emptyNotes,
    );
    expect(rows[0].status).toBe('unmatched');
    expect(rows[0].manualOptions).toEqual([]);
    expect(
      countUnmatchedAvailableAmazonOrders(data, emptyNotes, rows, 'USD'),
    ).toBe(0);
  });
  it('retains fractional CLP line totals in a ZIP upgrade preview', () => {
    const orderId = '111-1234567-1234567';
    const notes = `[Amazon Order: ${orderId}]\nSource: Order history PDF\nProduct text:\n  > Old item\n[/Amazon]`;
    const rows = matchAmazonTransactions(
      [transaction('charge', { currency: 'CLP', amount: -12349 })],
      amazonExport([item({ orderId, currency: 'CLP', total: '123.49' })]),
      buildAmazonNotesIndex([{ id: 'charge', notes }]),
    );
    expect(rows[0].attachment?.proposed).toContain('123.49');
  });
  it.each(['JPY', 'KRW', 'IRR'])(
    'matches ZIP %s purchases in Actual units and excludes unsafe refunds',
    currency => {
      const data = amazonExport(
        [item({ currency, total: '5000' })],
        [refund({ currency, amount: '5000', date: '2026-12-01' })],
      );
      const rows = matchAmazonTransactions(
        [
          transaction('correct', { currency, amount: -500000 }),
          transaction('smaller', { currency, amount: -5000 }),
          transaction('credit', { currency, amount: 500000 }),
          transaction('small-credit', { currency, amount: 5000 }),
        ],
        data,
        emptyNotes,
      );
      expect(rows.map(row => row.status)).toEqual([
        'matched',
        'unmatched',
        'unmatched',
        'unmatched',
      ]);
      expect(rows[0].options[0].amount).toBe(500000);
      expect(rows[2].reason).toBe('unsupported-refund-currency');
    },
  );
  it('does not stage a legacy JPY refund replacement or alter its identity', () => {
    const notes =
      '[Amazon Refund: order-1]\nRefund date: 2026-12-01\nRefund amount: JPY 5000\n[/Amazon]';
    const data = amazonExport(
      [],
      [refund({ currency: 'JPY', amount: '5000', date: '2026-12-01' })],
    );
    const rows = matchAmazonTransactions(
      [transaction('credit', { currency: 'JPY', amount: 500000 })],
      data,
      buildAmazonNotesIndex([{ id: 'credit', notes }]),
    );
    expect(rows[0].attachment?.status).toBe('unavailable');
    expect(rows[0].attachment?.current).toBe(notes);
  });
  it('does not stage a ZIP replacement for an unknown same-order Notes block', () => {
    const notes = '[Amazon Order: order-1]\nUser annotation\n[/Amazon]';
    const rows = matchAmazonTransactions(
      [transaction('charge')],
      amazonExport([item()]),
      buildAmazonNotesIndex([{ id: 'charge', notes }]),
    );
    expect(rows[0].attachment?.status).toBe('unavailable');
    expect(rows[0].attachment?.unsafeZipReplacement).toBe(true);
  });
  it('previews an eligible same-order PDF replacement while protecting priced ZIP details', () => {
    const orderId = '111-1234567-1234567';
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId,
            date: '2026-11-29',
            total: '53.11',
            products: ['New item'],
          },
        ],
        'USD',
      ),
    };
    const pdfNotes = `[Amazon Order: ${orderId}]\nSource: Order history PDF\nProduct text:\n  > Old item\n[/Amazon]`;
    const zipNotes = `[Amazon Order: ${orderId}]\nSource: Order history PDF\n- Old item ($53.11)\n[/Amazon]`;
    const rowFor = (notes: string) =>
      matchAmazonTransactions(
        [transaction('charge')],
        data,
        buildAmazonNotesIndex([{ id: 'charge', notes }]),
      )[0];
    expect(rowFor(pdfNotes).attachment).toMatchObject({
      status: 'different',
      current: pdfNotes,
      proposed: `[Amazon Order: ${orderId}]\nSource: Order history PDF\nProduct text:\n  > New item\n[/Amazon]`,
    });
    expect(rowFor(zipNotes).attachment).toMatchObject({
      status: 'unavailable',
      pdfBlockReason: 'not-pdf-only',
    });
  });
  it('counts distinct valid unowned orders without suggestions once at review start', () => {
    const data = amazonExport([
      item({ orderId: 'suggested', total: '53.11' }),
      item({ orderId: 'unused', total: '10.00' }),
      item({ orderId: 'unused', total: '5.00' }),
      item({ orderId: 'owned', total: '12.00' }),
      item({ orderId: 'invalid', total: '0.00' }),
      item({ orderId: 'foreign', currency: 'JPY', total: '99' }),
      item({
        orderId: 'undated',
        orderDate: 'invalid',
        shipDate: 'invalid',
        total: '11.00',
      }),
    ]);
    const notes = {
      ...emptyNotes,
      purchaseOwners: new Map([['owned', new Set(['other'])]]),
    };
    const rows = matchAmazonTransactions(
      [transaction('charge'), transaction('other-charge')],
      data,
      notes,
    );
    expect(rows[0].status).toBe('needs-review');
    expect(countUnmatchedAvailableAmazonOrders(data, notes, rows, 'USD')).toBe(
      1,
    );
  });
  it('matches the entire PDF order on its order date and preserves unsegmented product text', () => {
    const sections = [
      { productIndex: 0, before: 'Water filter', after: 'replacement kit' },
      {
        beforeProductIndex: 0,
        productIndex: 1,
        before: 'Extra',
        after: 'text',
      },
    ];
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId: '111-1234567-1234567',
            date: '2026-11-29',
            total: '53.11',
            products: ['Foil'],
            unsegmentedProductText: sections,
          },
        ],
        'USD',
      ),
    };
    const rows = matchAmazonTransactions(
      [
        transaction('exact', { date: '2026-12-02' }),
        transaction('outside', { date: '2026-12-03' }),
        transaction('split', { amount: -2225 }),
        transaction('credit', { amount: 5311 }),
      ],
      data,
      emptyNotes,
    );
    expect(rows[0]).toMatchObject({
      status: 'matched',
      options: [
        {
          amount: 5311,
          qualifyingDate: '2026-11-29',
          dateGapDays: 3,
          products: [
            'Water filter',
            'replacement kit',
            'Extra',
            'Foil',
            'text',
          ],
          hasUnsegmentedProductText: true,
        },
      ],
    });
    expect(rows.slice(1).map(row => row.status)).toEqual([
      'unmatched',
      'unmatched',
    ]);
    expect(rows.map(row => row.id)).not.toContain('credit');
    expect(rows[1].manualOptions?.[0]).toMatchObject({
      hasUnsegmentedProductText: true,
      matchDates: ['2026-11-29'],
    });
  });

  it('shares manual candidates across unmatched dates instead of cloning every order', () => {
    const orders = Array.from({ length: 1000 }, (_, index) =>
      item({ orderId: `order-${index}`, total: '100.00' }),
    );
    const charges = Array.from({ length: 500 }, (_, index) =>
      transaction(`charge-${index}`, {
        date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
        amount: -1,
      }),
    );
    const rows = matchAmazonTransactions(
      charges,
      amazonExport(orders),
      emptyNotes,
    );
    expect(rows.every(row => row.status === 'unmatched')).toBe(true);
    expect(rows[0].manualOptions).toHaveLength(1000);
    expect(rows.every(row => row.manualOptions === rows[0].manualOptions)).toBe(
      true,
    );
  });

  it('preserves the nearest ZIP shipment date and distance as match evidence', () => {
    const [row] = matchAmazonTransactions(
      [transaction('charge', { date: '2026-12-03' })],
      amazonExport([item()]),
      emptyNotes,
    );
    expect(row.options[0]).toMatchObject({
      qualifyingDate: '2026-12-01',
      dateGapDays: 2,
    });
  });

  it('refuses unrecognized currency codes and mismatched amount precision', () => {
    const rows = matchAmazonTransactions(
      [
        transaction('unsupported', { currency: 'ZZZ' }),
        transaction('precision'),
      ],
      amazonExport([
        item({ currency: 'ZZZ' }),
        item({ orderId: 'invalid-precision', total: '53.111' }),
      ]),
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual(['unmatched', 'unmatched']);
    expect(rows.every(row => row.manualOptions?.length === 0)).toBe(true);
  });

  it('leaves tied PDF transactions for review and does not group split charges', () => {
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId: '111-1234567-1234567',
            date: '2026-12-01',
            total: '53.11',
            products: ['Foil'],
          },
        ],
        'USD',
      ),
    };
    const rows = matchAmazonTransactions(
      [
        transaction('before', { date: '2026-11-30' }),
        transaction('after', { date: '2026-12-02' }),
        transaction('split', { amount: -2225 }),
      ],
      data,
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual([
      'needs-review',
      'needs-review',
      'unmatched',
    ]);
    expect(rows[0].reason).toBe('purchase-date-tie');
  });

  it('enforces the PDF date window on either side of the order date', () => {
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId: '111-1234567-1234567',
            date: '2026-12-01',
            total: '53.11',
            products: ['Foil'],
          },
        ],
        'USD',
      ),
    };
    for (const [date, expected] of [
      ['2026-11-27', 'unmatched'],
      ['2026-11-28', 'matched'],
      ['2026-12-04', 'matched'],
      ['2026-12-05', 'unmatched'],
    ] as const) {
      expect(
        matchAmazonTransactions(
          [transaction(date, { date })],
          data,
          emptyNotes,
        )[0].status,
      ).toBe(expected);
    }
  });

  it('does not auto-select competing PDF orders for the same charge', () => {
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId: '111-1234567-1234567',
            date: '2026-12-01',
            total: '53.11',
            products: ['Item A'],
          },
          {
            status: 'valid',
            orderId: '111-1234567-7654321',
            date: '2026-11-30',
            total: '53.11',
            products: ['Item B'],
          },
        ],
        'USD',
      ),
    };
    const [row] = matchAmazonTransactions(
      [transaction('charge')],
      data,
      emptyNotes,
    );
    expect(row).toMatchObject({
      status: 'needs-review',
      reason: 'purchase-conflict',
    });
    expect(row.options).toHaveLength(2);
    expect(row.manualOptions?.map(option => option.orderId)).toEqual([
      '111-1234567-1234567',
      '111-1234567-7654321',
    ]);
  });

  it('exposes the shared manual pool for a matched debit as well as an unmatched debit', () => {
    const data = amazonExport([
      item(),
      item({ orderId: 'order-2', total: '70.00' }),
    ]);
    const rows = matchAmazonTransactions(
      [transaction('matched'), transaction('unmatched', { amount: -1 })],
      data,
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual(['matched', 'unmatched']);
    expect(rows[0].manualOptions).toBe(rows[1].manualOptions);
    expect(rows[0].manualOptions).toHaveLength(2);
  });

  it('does not reuse a PDF order owned outside the scope or a conflicting PDF observation', () => {
    const observation = {
      status: 'valid' as const,
      orderId: '111-1234567-1234567',
      date: '2026-11-29',
      total: '53.11',
      products: ['Foil'],
    };
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders([observation], 'USD'),
    };
    const owners = {
      ...emptyNotes,
      purchaseOwners: new Map([[observation.orderId, new Set(['elsewhere'])]]),
    };
    expect(
      matchAmazonTransactions([transaction('here')], data, owners)[0],
    ).toMatchObject({ status: 'unmatched', manualOptions: [] });
    const conflicting = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [observation, { ...observation, total: '45.00' }],
        'USD',
      ),
    };
    expect(
      matchAmazonTransactions([transaction('here')], conflicting, emptyNotes)[0]
        .status,
    ).toBe('unmatched');
  });

  it.each([
    'punctuation',
    'missing-colon',
    'hash-prefix',
    'wrapped',
    'wrapped-missing-bracket',
    'wrapped-with-trailing-text',
    'wrapped-bad-bracket-with-prose',
  ])(
    'does not reuse an order found in a malformed Notes marker on another account: %s',
    marker => {
      const orderId = '111-1234567-1234567';
      const data = {
        source: 'pdf' as const,
        ...reconcileAmazonPdfOrders(
          [
            {
              status: 'valid',
              orderId,
              date: '2026-11-29',
              total: '53.11',
              products: ['Foil'],
            },
          ],
          'USD',
        ),
      };
      const notes = buildAmazonNotesIndex([
        {
          id: 'other-account',
          notes:
            marker === 'punctuation'
              ? `[Amazon Order: ${orderId})`
              : marker === 'missing-colon'
                ? `[Amazon Order ${orderId}]`
                : marker.startsWith('wrapped')
                  ? `[Amazon Order:\n${orderId}${marker === 'wrapped-missing-bracket' ? '' : marker === 'wrapped-bad-bracket-with-prose' ? ')' : ']'}${marker === 'wrapped-with-trailing-text' || marker === 'wrapped-bad-bracket-with-prose' ? ' See also 111-0000000-0000002' : ''}\n- Synthetic item\n[/Amazon]`
                  : `[Amazon Order: #${orderId}]`,
        },
      ]);
      const [row] = matchAmazonTransactions(
        [transaction('charge')],
        data,
        notes,
      );
      expect(row).toMatchObject({ status: 'unmatched', manualOptions: [] });
    },
  );

  it('does not block an order only mentioned in text after another marker', () => {
    const orderId = '111-1234567-1234567';
    const data = {
      source: 'pdf' as const,
      ...reconcileAmazonPdfOrders(
        [
          {
            status: 'valid',
            orderId,
            date: '2026-11-29',
            total: '53.11',
            products: ['Foil'],
          },
        ],
        'USD',
      ),
    };
    const notes = buildAmazonNotesIndex([
      {
        id: 'other',
        notes: `[Amazon Order: 111-7654321-7654321] See also ${orderId}\n[/Amazon]`,
      },
    ]);
    expect(
      matchAmazonTransactions([transaction('charge')], data, notes)[0].status,
    ).toBe('matched');
  });

  it('qualifies only the documented, trimmed, case-insensitive displayed payees', () => {
    const payees = [
      ' Amazon ',
      'Amazon.com',
      'Amazon Mktpl*EXAMPLE',
      'aMaZoN Prime * Example',
      'AMZN Mktplace*X1',
      'AMZN.com*A',
      'Payment Thank You-Mobile',
      'Amazon Web Services',
      'Not Amazon',
      'AMAZON.COM.BR',
      'AMZN Marketplace*X1',
    ];
    const rows = matchAmazonTransactions(
      payees.map(payee => transaction(payee, { payee, notes: 'Amazon' })),
      amazonExport([]),
      emptyNotes,
    );
    expect(rows.map(row => row.id)).toEqual(payees.slice(0, 6));
    expect(rows.every(row => !('notes' in row))).toBe(true);
  });

  it('matches one whole exact-amount debit using the line totals once each', () => {
    const data = amazonExport([
      item({ total: '12.98', productName: 'Foil' }),
      item({ total: '9.27', productName: 'Spatulas' }),
      item({ total: '30.86' }),
      item({ currency: 'CAD' }),
      item({ orderId: 'zero', total: '0.00' }),
    ]);
    const rows = matchAmazonTransactions(
      [
        transaction('full', { currency: 'usd ' }),
        transaction('split-1', { amount: -2225 }),
        transaction('split-2', { amount: -3086 }),
        transaction('wrong-sign', { amount: 5311 }),
        transaction('wrong-currency', { currency: 'EUR' }),
        transaction('zero', { amount: 0 }),
      ],
      data,
      emptyNotes,
    );
    expect(rows[0]).toMatchObject({
      status: 'matched',
      options: [
        {
          orderId: 'order-1',
          amount: 5311,
          products: ['Foil', 'Spatulas', 'Water pitcher'],
        },
      ],
    });
    expect(rows.slice(1).map(row => row.status)).toEqual(
      Array(5).fill('unmatched'),
    );
    expect(summarizeAmazonExport(data).positiveOrders).toBe(2);
  });

  it('uses the nearest order or shipment day and includes day 3 but not day 4', () => {
    const data = amazonExport([item()]);
    const findRows = (dates: string[]) =>
      matchAmazonTransactions(
        dates.map(date => transaction(date, { date })),
        data,
        emptyNotes,
      );
    expect(
      findRows(['2026-11-30', '2026-12-03']).map(row => row.status),
    ).toEqual(['matched', 'unmatched']);
    expect(
      findRows(['2026-12-04', '2026-12-05']).map(row => row.status),
    ).toEqual(['matched', 'unmatched']);
    expect(
      findRows(['2026-11-26', '2026-11-25']).map(row => row.status),
    ).toEqual(['matched', 'unmatched']);
  });

  it('converts zoned timestamps but does not shift date-only fields', () => {
    const data = amazonExport([
      item({ orderDate: '2026-12-02T01:59:00Z', shipDate: '' }),
    ]);
    const transactions = [transaction('candidate', { date: '2026-12-05' })];
    expect(
      matchAmazonTransactions(
        transactions,
        data,
        emptyNotes,
        'America/Los_Angeles',
      )[0].status,
    ).toBe('unmatched');
    expect(
      matchAmazonTransactions(transactions, data, emptyNotes, 'UTC')[0].status,
    ).toBe('matched');
  });

  it('uses Actual precision and never rounds excess-precision line amounts', () => {
    const rows = matchAmazonTransactions(
      [
        transaction('yen', { amount: -1500, currency: 'JPY' }),
        transaction('yen-small', { amount: -15, currency: 'JPY' }),
        transaction('usd'),
      ],
      amazonExport([
        item({ currency: 'JPY', total: '15.00' }),
        item({ total: '53.109' }),
      ]),
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual([
      'matched',
      'unmatched',
      'unmatched',
    ]);
  });

  it('leaves equally close charges for review', () => {
    const rows = matchAmazonTransactions(
      [
        transaction('date1', { date: '2026-11-30' }),
        transaction('date2', { date: '2026-12-02' }),
      ],
      amazonExport([item()]),
      emptyNotes,
    );
    expect(rows.map(row => [row.status, row.reason])).toEqual([
      ['needs-review', 'purchase-date-tie'],
      ['needs-review', 'purchase-date-tie'],
    ]);
  });

  it('does not recommend a competing order elsewhere just because it has a closer charge', () => {
    const rows = matchAmazonTransactions(
      [transaction('closer'), transaction('shared', { date: '2026-12-04' })],
      amazonExport([
        item(),
        item({ orderId: 'order-2', orderDate: '2026-12-05', shipDate: '' }),
      ]),
      emptyNotes,
    );
    expect(rows.map(row => row.reason)).toEqual([
      'purchase-conflict',
      'purchase-conflict',
    ]);
    expect(rows[1].options.map(option => option.orderId)).toEqual([
      'order-1',
      'order-2',
    ]);
  });

  it('does not automatically attach an order ID twice across currency groups', () => {
    const rows = matchAmazonTransactions(
      [transaction('us'), transaction('ca', { currency: 'CAD' })],
      amazonExport([item(), item({ currency: 'CAD' })]),
      emptyNotes,
    );
    expect(rows.map(row => row.reason)).toEqual([
      'purchase-conflict',
      'purchase-conflict',
    ]);
  });

  it('blocks repeat purchases across accounts but keeps completed refunds independent', () => {
    const rows = matchAmazonTransactions(
      [
        transaction('original', { account: 'outside-current-account' }),
        transaction('new'),
        transaction('credit', { amount: 1298, date: '2026-12-12' }),
      ],
      amazonExport([item()], [refund()]),
      {
        purchaseOwners: new Map([['order-1', new Set(['original'])]]),
        attachedTransactionIds: new Set(['original']),
      },
    );
    expect(rows.map(row => row.status)).toEqual([
      'previously-attached',
      'unmatched',
      'matched',
    ]);
    expect(rows[2].options[0]).toMatchObject({
      kind: 'refund',
      products: ['Water pitcher'],
    });
  });

  it('does not suggest an already attached refund across time zones or accounts', () => {
    const data = amazonExport([], [refund({ date: '2026-12-10T01:00:00Z' })]);
    const notes =
      '[Amazon Refund: order-1]\nRefund date: 2026-12-10\nRefund amount: USD 12.98\n[/Amazon]';
    const index = buildAmazonNotesIndex([{ id: 'other-account', notes }]);
    for (const timeZone of ['UTC', 'America/Chicago']) {
      const [row] = matchAmazonTransactions(
        [transaction('credit', { amount: 1298, date: '2026-12-10' })],
        data,
        index,
        timeZone,
      );
      expect(row.status).toBe('unmatched');
      const [available] = matchAmazonTransactions(
        [transaction('credit', { amount: 1298, date: '2026-12-10' })],
        data,
        emptyNotes,
        timeZone,
      );
      expect(available.options[0].refundDate).toBe('2026-12-10');
    }
  });

  it('does not suggest refunds for an order with a legacy unidentifiable refund', () => {
    const index = buildAmazonNotesIndex([
      {
        id: 'old',
        notes: '[Amazon Refund: order-1]\nRefund amount: $12.98\n[/Amazon]',
      },
    ]);
    const [row] = matchAmazonTransactions(
      [transaction('credit', { amount: 1298, date: '2026-12-09' })],
      amazonExport([], [refund()]),
      index,
    );
    expect(row.status).toBe('unmatched');
  });

  it('keeps distinct export refund dates even when both fall on the same local day', () => {
    const data = amazonExport(
      [],
      [
        refund({ date: '2026-12-09T20:00:00Z' }),
        refund({ date: '2026-12-10T01:00:00Z' }),
      ],
    );
    const [row] = matchAmazonTransactions(
      [transaction('credit', { amount: 1298, date: '2026-12-09' })],
      data,
      emptyNotes,
      'America/Chicago',
    );
    expect(row.reason).toBe('refund-conflict');
    expect(row.options.map(option => option.refundDate)).toEqual([
      '2026-12-09',
      '2026-12-10',
    ]);
  });

  it('excludes gift refunds and only compares deposits against the refund date', () => {
    const data = amazonExport(
      [item()],
      [
        refund({ destination: 'ElectronicGiftCertificate' }),
        refund({ amount: '22.15' }),
      ],
    );
    const rows = matchAmazonTransactions(
      [
        transaction('gift', { amount: 1298, date: '2026-12-09' }),
        transaction('order-day', { amount: 2215 }),
        transaction('day-4', { amount: 2215, date: '2026-12-13' }),
        transaction('day-3', { amount: 2215, date: '2026-12-06' }),
      ],
      data,
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual([
      'unmatched',
      'unmatched',
      'unmatched',
      'matched',
    ]);
    expect(summarizeAmazonExport(data)).toEqual({
      positiveOrders: 1,
      excludedGiftRefunds: 1,
    });
  });

  it('holds unknown destinations, duplicate-looking refunds and competing deposits for review', () => {
    const rows = matchAmazonTransactions(
      [
        transaction('unknown', { amount: 1298, date: '2026-12-09' }),
        transaction('duplicates', { amount: 2000, date: '2026-12-09' }),
        transaction('credit1', { amount: 3000, date: '2026-12-09' }),
        transaction('credit2', { amount: 3000, date: '2026-12-10' }),
      ],
      amazonExport(
        [],
        [
          refund({ destination: 'OriginalPaymentMethod' }),
          refund({ amount: '20' }),
          refund({ amount: '20.00' }),
          refund({ amount: '30.00' }),
        ],
      ),
      emptyNotes,
    );
    expect(rows.map(row => row.status)).toEqual(Array(4).fill('needs-review'));
    expect(rows.map(row => row.reason)).toEqual([
      'unknown-refund-destination',
      'duplicate-refund',
      'refund-conflict',
      'refund-conflict',
    ]);
    expect(rows[1].options).toHaveLength(1);
  });

  it('retains unknown destination on an option competing with a bank refund', () => {
    const [row] = matchAmazonTransactions(
      [transaction('credit', { amount: 1298, date: '2026-12-09' })],
      amazonExport(
        [],
        [
          refund({ orderId: 'bank' }),
          refund({ orderId: 'unknown', destination: null }),
        ],
      ),
      emptyNotes,
    );
    expect(row.reason).toBe('refund-conflict');
    expect(
      row.options.map(option => [option.orderId, option.unknownDestination]),
    ).toEqual([
      ['bank', false],
      ['unknown', true],
    ]);
  });

  it('stops when the number of equally eligible combinations is excessive', () => {
    expect(() =>
      matchAmazonTransactions(
        Array.from({ length: 501 }, (_, i) => transaction(`transaction-${i}`)),
        amazonExport(
          Array.from({ length: 501 }, (_, i) =>
            item({ orderId: `order-${i}` }),
          ),
        ),
        emptyNotes,
      ),
    ).toThrow('Too many Amazon match candidates');
  });

  it('keeps manual orders outside the date window but excludes orders already attached elsewhere', () => {
    const rows = matchAmazonTransactions(
      [transaction('manual', { date: '2026-12-30' })],
      amazonExport([item(), item({ orderId: 'already-owned' })]),
      {
        purchaseOwners: new Map([
          ['already-owned', new Set(['other-account'])],
        ]),
        attachedTransactionIds: new Set(),
      },
    );
    expect(rows[0].status).toBe('unmatched');
    expect(rows[0].manualOptions?.map(option => option.orderId)).toEqual([
      'order-1',
    ]);
  });

  it('compares a valid attached block and prevents replacement of malformed blocks', () => {
    const notes =
      '[Amazon Order: order-1]\n- Water pitcher ($53.11)\n[/Amazon]';
    const rows = matchAmazonTransactions(
      [transaction('same'), transaction('different'), transaction('broken')],
      amazonExport([item()]),
      {
        purchaseOwners: new Map(),
        attachedTransactionIds: new Set(['same', 'different', 'broken']),
        notesByTransaction: new Map([
          ['same', notes],
          ['different', notes.replace('Water pitcher', 'Old product')],
          ['broken', '[Amazon Order: order-1]'],
        ]),
      },
    );
    expect(rows.map(row => row.attachment?.status)).toEqual([
      'identical',
      'different',
      'malformed',
    ]);
    expect(rows[1].attachment?.proposed).toContain('Water pitcher');
    expect(rows[2].attachment?.option).toBeUndefined();
  });

  it('does not propose replacing a purchase also attached to another account', () => {
    const notes = '[Amazon Order: order-1]\n- Old product ($53.11)\n[/Amazon]';
    const [row] = matchAmazonTransactions(
      [transaction('current')],
      amazonExport([item()]),
      {
        purchaseOwners: new Map([['order-1', new Set(['current', 'other'])]]),
        attachedTransactionIds: new Set(['current']),
        notesByTransaction: new Map([['current', notes]]),
      },
    );
    expect(row.attachment?.status).toBe('unavailable');
    expect(row.attachment?.option).toBeUndefined();
  });
});
