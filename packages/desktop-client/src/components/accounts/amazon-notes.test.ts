import { extractTagsFromText } from '@actual-app/core/shared/tags';
import { describe, expect, it } from 'vitest';

import {
  buildAmazonNotesIndex,
  findAmazonPurchaseConflicts,
  formatAmazonNoteBlock,
  parseAmazonNotes,
  planAmazonNoteUpdate,
} from './amazon-notes';
import type { AmazonNoteDetails } from './amazon-notes';

const purchase = {
  kind: 'purchase',
  orderId: '112-0000000-0000001',
  items: [
    { productName: 'Water pitcher (full original name)', lineTotal: '$30.86' },
  ],
} satisfies AmazonNoteDetails;
const orderBlock = [
  '[Amazon Order: 112-0000000-0000001]',
  '- Water pitcher (full original name) ($30.86)',
  '[/Amazon]',
].join('\n');
const firstRefund = {
  kind: 'refund',
  orderId: purchase.orderId,
  refundAmount: '$9.27',
  originalItems: [
    'Water pitcher (full original name)',
    'Stainless steel spatulas',
  ],
} satisfies AmazonNoteDetails;
const firstRefundBlock = [
  '[Amazon Refund: 112-0000000-0000001]',
  'Refund amount: $9.27',
  'Original order items:',
  '- Water pitcher (full original name)',
  '- Stainless steel spatulas',
  '[/Amazon]',
].join('\n');

describe('Amazon note blocks', () => {
  it('keeps product hashes as literal text rather than transaction tags', () => {
    const block = formatAmazonNoteBlock({
      ...purchase,
      items: [{ productName: 'Brush #Kitchen ##2', lineTotal: '$5.00' }],
    });
    expect(block).not.toBeNull();
    expect(extractTagsFromText(block!)).toEqual([]);
    expect(block).toContain('Brush ##Kitchen ###2');
  });
  it('formats and recognizes purchases with full names and line totals', () => {
    expect(formatAmazonNoteBlock(purchase)).toBe(orderBlock);
    expect(parseAmazonNotes(orderBlock)).toEqual({
      status: 'attached',
      block: {
        kind: 'purchase',
        orderId: purchase.orderId,
        start: 0,
        end: orderBlock.length,
        text: orderBlock,
      },
    });
  });

  it('labels refund amounts and the original order items separately', () => {
    expect(formatAmazonNoteBlock(firstRefund)).toBe(firstRefundBlock);
    expect(parseAmazonNotes(firstRefundBlock)).toMatchObject({
      status: 'attached',
      block: { kind: 'refund', orderId: purchase.orderId },
    });
  });

  it.each([
    ['USD', 927, 'USD 9.27'],
    ['JPY', 927, 'JPY 927'],
  ])(
    'round trips %s refund identity in CRLF notes',
    (currency, amount, formatted) => {
      const identity = { date: '2026-12-09', currency, amount };
      const block = formatAmazonNoteBlock({ ...firstRefund, identity });
      expect(block).toContain(
        `Refund date: 2026-12-09\nRefund amount: ${formatted}`,
      );
      const parsed = parseAmazonNotes(block!.replaceAll('\n', '\r\n'));
      expect(parsed).toMatchObject({
        status: 'attached',
        block: { refundIdentity: identity },
      });
    },
  );

  it('treats a refund with conflicting identity headers as unresolved', () => {
    const notes =
      '[Amazon Refund: order-1]\nRefund date: 2026-12-09\nRefund amount: USD 9.27\nRefund date: 2026-12-10\n[/Amazon]';
    const index = buildAmazonNotesIndex([{ id: 'other', notes }]);
    expect(index.unresolvedRefundOrderIds.has('order-1')).toBe(true);
    expect(index.refundOwners.size).toBe(0);
  });

  it('appends after a blank line without trimming personal text', () => {
    expect(planAmazonNoteUpdate('  Shopping  \r\n', purchase)).toEqual({
      status: 'append',
      notes: '  Shopping  \r\n\r\n' + orderBlock.replaceAll('\n', '\r\n'),
    });
    expect(planAmazonNoteUpdate('Shopping\n\n', purchase)).toEqual({
      status: 'append',
      notes: 'Shopping\n\n' + orderBlock,
    });
    expect(planAmazonNoteUpdate(null, purchase)).toEqual({
      status: 'append',
      notes: orderBlock,
    });
  });

  it('replaces only the markers and block between them', () => {
    const before = ' 🛍 Shopping\r\n\n';
    const after = '\r\n  keep this\n \t';
    expect(
      planAmazonNoteUpdate(before + orderBlock + after, firstRefund),
    ).toEqual({
      status: 'replace',
      notes: before + firstRefundBlock + after,
    });
  });

  it('keeps the original note when reimported details are identical', () => {
    const notes = 'Shopping\r\n\r\n' + orderBlock.replaceAll('\n', '\r\n');
    expect(planAmazonNoteUpdate(notes, purchase)).toEqual({
      status: 'identical',
      notes,
    });
  });

  it.each([
    ['[Amazon Order: 112-0000000-0000001]\n- Broken', 'malformed'],
    ['[Amazon Order: 112-0000000-0000001\n[/Amazon]', 'malformed'],
    ['[Amazon Order: 112-0000000-0000001]\n[/Amazon', 'malformed'],
    ['[/Amazon]', 'malformed'],
    [orderBlock + '\n' + firstRefundBlock, 'ambiguous'],
    ['[Amazon Order: bad]\n' + firstRefundBlock, 'ambiguous'],
    [orderBlock + '\n[/Amazon]', 'ambiguous'],
  ])('blocks updates when marker bounds are unsafe (%s)', (notes, status) => {
    expect(planAmazonNoteUpdate(notes, purchase)).toEqual({ status });
  });

  it('does not treat prose about Amazon as an attachment', () => {
    expect(
      parseAmazonNotes('Amazon order notes\nSee [Amazon Order: ID] examples.'),
    ).toEqual({
      status: 'none',
    });
  });

  it('keeps marker-like text in a multiline name inside the product line', () => {
    const notes = formatAmazonNoteBlock({
      ...purchase,
      items: [{ productName: 'Water pitcher\n[/Amazon]', lineTotal: '$30.86' }],
    });
    expect(notes).toBe(
      '[Amazon Order: 112-0000000-0000001]\n- Water pitcher\n  > [/Amazon] ($30.86)\n[/Amazon]',
    );
    expect(parseAmazonNotes(notes)).toMatchObject({ status: 'attached' });
  });

  it('refuses to format a malformed identifier', () => {
    expect(
      planAmazonNoteUpdate('Shopping', {
        ...purchase,
        orderId: 'bad]\n[/Amazon]',
      }),
    ).toEqual({
      status: 'invalid-details',
    });
  });
});

describe('Amazon purchase ownership', () => {
  it('detects existing purchases on other accounts and permits comparison on the owning transaction', () => {
    const index = buildAmazonNotesIndex([
      { id: 'card-a', notes: orderBlock },
      { id: 'card-b' },
    ]);
    expect(index.purchaseOwners.get(purchase.orderId)).toEqual(
      new Set(['card-a']),
    );
    expect(index.attachedTransactionIds).toEqual(new Set(['card-a']));
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...purchase, transactionId: 'card-a' },
      ]),
    ).toEqual(new Set());
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...purchase, transactionId: 'card-b' },
      ]),
    ).toEqual(new Set(['card-b']));
  });

  it('does not treat refunds for the same order as duplicate purchases', () => {
    const index = buildAmazonNotesIndex([
      { id: 'card-a', notes: orderBlock },
      { id: 'refund-a', notes: firstRefundBlock },
      { id: 'refund-b', notes: firstRefundBlock.replace('$9.27', '$12.98') },
    ]);
    expect(index.attachedTransactionIds).toEqual(
      new Set(['card-a', 'refund-a', 'refund-b']),
    );
    expect(index.purchaseOwners.get(purchase.orderId)).toEqual(
      new Set(['card-a']),
    );
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...firstRefund, transactionId: 'refund-a' },
        { ...firstRefund, transactionId: 'refund-b' },
      ]),
    ).toEqual(new Set());
  });

  it('blocks duplicate purchases in a confirmation batch', () => {
    const index = buildAmazonNotesIndex([]);
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...purchase, transactionId: 'card-a' },
        { ...purchase, transactionId: 'card-b' },
      ]),
    ).toEqual(new Set(['card-a', 'card-b']));
  });

  it('blocks reuse from recognizable malformed or ambiguous purchase markers', () => {
    const index = buildAmazonNotesIndex([
      { id: 'card-a', notes: '[Amazon Order: 112-0000000-0000001' },
      { id: 'card-b', notes: firstRefundBlock + '\n' + orderBlock },
    ]);
    expect(index.attachedTransactionIds).toEqual(new Set(['card-a', 'card-b']));
    expect(index.purchaseOwners.get(purchase.orderId)).toEqual(
      new Set(['card-a', 'card-b']),
    );
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...purchase, transactionId: 'card-a' },
      ]),
    ).toEqual(new Set(['card-a']));
  });

  it('reserves a canonical order ID wrapped onto the next marker line', () => {
    const orderId = '112-0000000-0000001';
    const index = buildAmazonNotesIndex([
      {
        id: 'order-owner',
        notes: `[Amazon Order:\n${orderId}]\n- Synthetic item\n[/Amazon]`,
      },
      {
        id: 'refund-owner',
        notes: `[Amazon Refund:\r\n${orderId}]\r\n[/Amazon]`,
      },
    ]);
    expect(index.purchaseOwners.get(orderId)).toEqual(new Set(['order-owner']));
    expect(index.unresolvedRefundOrderIds.has(orderId)).toBe(true);
    expect(
      findAmazonPurchaseConflicts(index, [
        { ...purchase, transactionId: 'other' },
      ]),
    ).toEqual(new Set(['other']));
    const refundOnly = buildAmazonNotesIndex([
      { id: 'refund', notes: `[Amazon Refund:\n${orderId}]\n[/Amazon]` },
    ]);
    expect(refundOnly.purchaseOwners.has(orderId)).toBe(false);
    const purchaseOnly = buildAmazonNotesIndex([
      { id: 'purchase', notes: `[Amazon Order:\n${orderId}]\n[/Amazon]` },
    ]);
    expect(purchaseOnly.unresolvedRefundOrderIds.has(orderId)).toBe(false);
  });

  it.each(['', ')'])(
    'reserves a wrapped canonical ID with a missing or malformed bracket: %s',
    suffix => {
      const orderId = '112-0000000-0000001';
      const purchaseNotes = `[Amazon Order:\n${orderId}${suffix}\n- Item\n[/Amazon]`;
      const index = buildAmazonNotesIndex([
        {
          id: 'purchase-owner',
          notes: purchaseNotes,
        },
        {
          id: 'refund-owner',
          notes: `[Amazon Refund:\r\n${orderId}${suffix}\r\n[/Amazon]`,
        },
      ]);
      expect(index.purchaseOwners.get(orderId)).toEqual(
        new Set(['purchase-owner']),
      );
      expect(index.unresolvedRefundOrderIds.has(orderId)).toBe(true);
      expect(parseAmazonNotes(purchaseNotes).status).toBe('malformed');
      expect(planAmazonNoteUpdate(purchaseNotes, purchase).status).toBe(
        'malformed',
      );
    },
  );

  it('does not reserve a separate order mentioned after a closed opener', () => {
    const index = buildAmazonNotesIndex([
      {
        id: 'owner',
        notes:
          '[Amazon Order: 112-0000000-0000002] See also 112-0000000-0000001\n[/Amazon]',
      },
    ]);
    expect(index.purchaseOwners.get('112-0000000-0000002')).toEqual(
      new Set(['owner']),
    );
    expect(index.purchaseOwners.has('112-0000000-0000001')).toBe(false);
  });

  it.each([
    '[Amazon Order:\n112-0000000-0000001) See also 112-0000000-0000002\n[/Amazon]',
    '[Amazon Order\n112-0000000-0000001]\n[/Amazon]',
    '[Amazon Order: 112-0000000-0000001 See also 112-0000000-0000002\n[/Amazon]',
  ])(
    'reserves the directly identified order but not a separate mention: %s',
    notes => {
      const index = buildAmazonNotesIndex([{ id: 'owner', notes }]);
      expect(index.purchaseOwners.get('112-0000000-0000001')).toEqual(
        new Set(['owner']),
      );
      expect(index.purchaseOwners.has('112-0000000-0000002')).toBe(false);
    },
  );

  it.each(['\n', '\r\n'])(
    'reserves only the bracketed wrapped ID when prose follows: %s',
    newline => {
      const first = '112-0000000-0000001';
      const second = '112-0000000-0000002';
      const index = buildAmazonNotesIndex([
        {
          id: 'purchase',
          notes: `[Amazon Order:${newline}${first}] See also ${second}${newline}[/Amazon]`,
        },
        {
          id: 'refund',
          notes: `[Amazon Refund:${newline}${first}] See also ${second}${newline}[/Amazon]`,
        },
      ]);
      expect(index.purchaseOwners.get(first)).toEqual(new Set(['purchase']));
      expect(index.unresolvedRefundOrderIds.has(first)).toBe(true);
      expect(index.purchaseOwners.has(second)).toBe(false);
      expect(index.unresolvedRefundOrderIds.has(second)).toBe(false);
    },
  );

  it('reserves a wrapped ID with whitespace before its closing bracket', () => {
    const index = buildAmazonNotesIndex([
      {
        id: 'owner',
        notes:
          '[Amazon Order:\n112-0000000-0000001  ] See also 112-0000000-0000002\n[/Amazon]',
      },
    ]);
    expect(index.purchaseOwners.get('112-0000000-0000001')).toEqual(
      new Set(['owner']),
    );
    expect(index.purchaseOwners.has('112-0000000-0000002')).toBe(false);
  });

  it.each([
    '[Amazon Order:\n\n112-0000000-0000001]',
    '[Amazon Order:\nOrder 112-0000000-0000001]',
    '[Amazon Order:\n112-0000000-0000001-extra]',
    '[Amazon Order:\n112-0000000-0000001 112-0000000-0000002]',
  ])('does not guess ownership from an ambiguous continuation: %s', notes => {
    const index = buildAmazonNotesIndex([{ id: 'owner', notes }]);
    expect(index.purchaseOwners.has('112-0000000-0000001')).toBe(false);
    expect(index.purchaseOwners.has('112-0000000-0000002')).toBe(false);
  });

  it.each([')', ',', ';', '.', ':', '/'])(
    'reserves IDs followed by malformed punctuation %s',
    punctuation => {
      const orderId = '112-0000000-0000001';
      const index = buildAmazonNotesIndex([
        { id: 'order-owner', notes: `[Amazon Order: ${orderId}${punctuation}` },
        {
          id: 'refund-owner',
          notes: `[Amazon Refund: ${orderId}${punctuation}`,
        },
      ]);
      expect(index.purchaseOwners.get(orderId)).toEqual(
        new Set(['order-owner']),
      );
      expect(index.unresolvedRefundOrderIds.has(orderId)).toBe(true);
      expect(
        findAmazonPurchaseConflicts(index, [
          { ...purchase, transactionId: 'other' },
        ]),
      ).toEqual(new Set(['other']));
    },
  );

  it('reserves recognizable canonical IDs when a marker is missing its colon', () => {
    const orderId = '112-0000000-0000001';
    const index = buildAmazonNotesIndex([
      { id: 'order-owner', notes: `[Amazon Order ${orderId}]` },
      { id: 'refund-owner', notes: `[Amazon Refund ${orderId}]` },
      { id: 'other', notes: '[Amazon Order ordinary-text]' },
    ]);
    expect(index.purchaseOwners.get(orderId)).toEqual(new Set(['order-owner']));
    expect(index.unresolvedRefundOrderIds.has(orderId)).toBe(true);
    expect(index.purchaseOwners.has('ordinary-text')).toBe(false);
  });

  it.each([': #', ' #', '#'])(
    'reserves canonical IDs after a %s prefix in malformed markers',
    separator => {
      const orderId = '112-0000000-0000001';
      const index = buildAmazonNotesIndex([
        { id: 'order-owner', notes: `[Amazon Order${separator}${orderId}]` },
        { id: 'refund-owner', notes: `[Amazon Refund${separator}${orderId}]` },
      ]);
      expect(index.purchaseOwners.get(orderId)).toEqual(
        new Set(['order-owner']),
      );
      expect(index.unresolvedRefundOrderIds.has(orderId)).toBe(true);
      expect(
        findAmazonPurchaseConflicts(index, [
          { ...purchase, transactionId: 'other' },
        ]),
      ).toEqual(new Set(['other']));
    },
  );

  it('does not guess a canonical ID from an ID with an additional suffix', () => {
    const index = buildAmazonNotesIndex([
      { id: 'owner', notes: '[Amazon Order: 112-0000000-0000001-extra]' },
    ]);
    expect(index.purchaseOwners.has('112-0000000-0000001')).toBe(false);
    expect(index.purchaseOwners.get('112-0000000-0000001-extra')).toEqual(
      new Set(['owner']),
    );
  });

  it('releases a purchase when a fresh lookup sees it was removed from Notes', () => {
    const selection = [{ ...purchase, transactionId: 'card-b' }];
    const before = buildAmazonNotesIndex([
      { id: 'card-a', notes: 'Shopping\n\n' + orderBlock },
    ]);
    const after = buildAmazonNotesIndex([{ id: 'card-a', notes: 'Shopping' }]);
    expect(findAmazonPurchaseConflicts(before, selection)).toEqual(
      new Set(['card-b']),
    );
    expect(findAmazonPurchaseConflicts(after, selection)).toEqual(new Set());
  });
});
