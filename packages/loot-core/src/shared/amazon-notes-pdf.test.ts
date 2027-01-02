import { describe, expect, it } from 'vitest';

import {
  canReplaceAmazonPurchaseWithZip,
  formatAmazonNoteBlock,
  formatAmazonPdfNoteBlock,
  planAmazonPdfNotePreview,
} from './amazon-notes';
import { currencies, getDecimalPlaces } from './currencies';

const details = {
  orderId: '123-1234567-1234567',
  productText: ['First half', 'continued text', 'Separate item'],
};
const block =
  '[Amazon Order: 123-1234567-1234567]\nSource: Order history PDF\nProduct text:\n  > First half\n  > continued text\n  > Separate item\n[/Amazon]';

describe('PDF Notes preview', () => {
  it('recognizes generated priced ZIP items with blank lines in the name', () => {
    const zip = formatAmazonNoteBlock({
      kind: 'purchase',
      orderId: details.orderId,
      items: [
        { productName: 'First line\n\nSecond line', lineTotal: '$12.50' },
      ],
    });
    expect(canReplaceAmazonPurchaseWithZip(zip, details.orderId)).toBe(true);
  });
  it('recognizes generated PDF text with interior blank lines', () => {
    const before = { ...details, productText: ['First line\n\nSecond line'] };
    const existing = formatAmazonPdfNoteBlock(before)!;
    expect(planAmazonPdfNotePreview(existing, details).status).toBe('replace');
    expect(canReplaceAmazonPurchaseWithZip(existing, details.orderId)).toBe(
      true,
    );
  });
  it.each([
    '3.5mm Audio Cable',
    'Synthetic Cable, 10.25-inch',
    'Synthetic Cable, 10.25 inches',
    'USB 3.0 Hub',
    'Try New Tool 12',
    'Lego 12-pack',
    'screw 12 count',
    'Top Shelf Organizer',
  ])('allows a normal product name: %s', product => {
    const before = { ...details, productText: [product] };
    const existing = formatAmazonPdfNoteBlock(before)!;
    expect(planAmazonPdfNotePreview(existing, details).status).toBe('replace');
    expect(canReplaceAmazonPurchaseWithZip(existing, details.orderId)).toBe(
      true,
    );
  });
  it('allows refreshing and upgrading a PDF containing a normal parenthesized product name', () => {
    const before = { ...details, productText: ['Water Filter (2-pack)'] };
    const existing = formatAmazonPdfNoteBlock(before)!;
    expect(planAmazonPdfNotePreview(existing, details).status).toBe('replace');
    expect(canReplaceAmazonPurchaseWithZip(existing, details.orderId)).toBe(
      true,
    );
  });
  it('does not treat a numbered annotation as a priced ZIP item', () => {
    const unknown = `[Amazon Order: ${details.orderId}]\n- User annotation (1)\n[/Amazon]`;
    expect(canReplaceAmazonPurchaseWithZip(unknown, details.orderId)).toBe(
      false,
    );
  });
  it('accepts generated prices for supported currencies and rejects price-like prose', () => {
    for (const { code } of currencies) {
      if (!code) continue;
      const amount = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
      }).format(1234.56);
      const notes = `[Amazon Order: ${details.orderId}]\n- Synthetic (2 pack) (${amount})\n[/Amazon]`;
      expect(
        canReplaceAmazonPurchaseWithZip(notes, details.orderId),
        code,
      ).toBe(true);
      const places = getDecimalPlaces(code);
      const exactAmount = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
        minimumFractionDigits: places,
        maximumFractionDigits: places,
      }).format(1234.56);
      const exactNotes = `[Amazon Order: ${details.orderId}]\n- Synthetic (${exactAmount})\n[/Amazon]`;
      expect(
        canReplaceAmazonPurchaseWithZip(exactNotes, details.orderId),
        `${code} exact`,
      ).toBe(true);
      const negativeAmount = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
      }).format(-1234.56);
      const negativeNotes = `[Amazon Order: ${details.orderId}]\n- Synthetic (${negativeAmount})\n[/Amazon]`;
      expect(
        canReplaceAmazonPurchaseWithZip(negativeNotes, details.orderId),
        `${code} negative`,
      ).toBe(true);
    }
    for (const text of [
      'Version 2',
      'USD 12.00 pending',
      'XYZ 12.00',
      '$12,34.00',
    ]) {
      const notes = `[Amazon Order: ${details.orderId}]\n- Synthetic (${text})\n[/Amazon]`;
      expect(
        canReplaceAmazonPurchaseWithZip(notes, details.orderId),
        text,
      ).toBe(false);
    }
  });
  it('identifies an unchanged PDF block even when the product name resembles a price', () => {
    const unchanged = { ...details, productText: ['Pantry pack (2.5 kg)'] };
    const formatted = formatAmazonPdfNoteBlock(unchanged)!;
    expect(planAmazonPdfNotePreview(formatted, unchanged).status).toBe(
      'identical',
    );
  });
  it('preserves ordered text without prices and escapes multiline markers', () => {
    expect(formatAmazonPdfNoteBlock(details)).toBe(block);
    const escaped = formatAmazonPdfNoteBlock({
      ...details,
      productText: ['Item #1\r\n[/Amazon]\n[Amazon Order: forged]'],
    });
    expect(escaped).toBe(
      '[Amazon Order: 123-1234567-1234567]\nSource: Order history PDF\nProduct text:\n  > Item ##1\n  > [/Amazon]\n  > [Amazon Order: forged]\n[/Amazon]',
    );
    expect(
      planAmazonPdfNotePreview('', {
        ...details,
        productText: ['Item\n[/Amazon]'],
      }).status,
    ).toBe('append');
  });

  it('appends while preserving existing text and newline style', () => {
    expect(planAmazonPdfNotePreview('Personal\r\n', details)).toEqual({
      status: 'append',
      notes: `Personal\r\n\r\n${block.replaceAll('\n', '\r\n')}`,
      block: block.replaceAll('\n', '\r\n'),
    });
  });

  it('previews a same-ID PDF replacement while preserving outside text exactly', () => {
    const oldBlock =
      '[Amazon Order: 123-1234567-1234567]\r\nSource: Order history PDF\r\nProduct text:\r\n  > Old item\r\n[/Amazon]';
    const result = planAmazonPdfNotePreview(
      `before\r\n${oldBlock}\r\nafter`,
      details,
    );
    expect(result).toEqual({
      status: 'replace',
      block: block.replaceAll('\n', '\r\n'),
      notes: `before\r\n${block.replaceAll('\n', '\r\n')}\r\nafter`,
    });
    expect(
      planAmazonPdfNotePreview(
        `before\r\n${block.replaceAll('\n', '\r\n')}\r\nafter`,
        details,
      ).status,
    ).toBe('identical');
  });

  it.each([
    [
      'priced ZIP',
      '[Amazon Order: 123-1234567-1234567]\n- Item ($10.00)\n[/Amazon]',
    ],
    [
      'edited source on priced ZIP',
      '[Amazon Order: 123-1234567-1234567]\nSource: Order history PDF\n- Item (10)\n[/Amazon]',
    ],
    [
      'conflicting source',
      '[Amazon Order: 123-1234567-1234567]\nSource: ZIP\n- Item\n[/Amazon]',
    ],
    [
      'unknown content',
      '[Amazon Order: 123-1234567-1234567]\nSource: Order history PDF\nUser annotation\n[/Amazon]',
    ],
    ...[
      '  > ',
      '- ',
      '  > Item (₩5,000) edited',
      '  > Item ₩5000',
      '  > Item KRW 5000',
      '  > Item Kč 5000',
      '  > Item (5000) edited',
      '  > Item 12.34 edited',
    ].map(line => [
      `unsafe PDF content: ${line}`,
      `[Amazon Order: 123-1234567-1234567]\nSource: Order history PDF\nProduct text:\n${line}\n[/Amazon]`,
    ]),
  ])('blocks %s', (_name, existing) => {
    expect(planAmazonPdfNotePreview(existing, details)).toEqual({
      status: 'blocked',
      reason: 'not-pdf-only',
    });
  });

  it('offers ZIP replacement only for an identifiable same-ID PDF or priced ZIP block', () => {
    const zip = formatAmazonNoteBlock({
      kind: 'purchase',
      orderId: details.orderId,
      items: [{ productName: 'Item\n[/Amazon]', lineTotal: 'USD 12.50' }],
    });
    expect(zip).not.toBeNull();
    expect(canReplaceAmazonPurchaseWithZip(zip, details.orderId)).toBe(true);
    expect(canReplaceAmazonPurchaseWithZip(block, details.orderId)).toBe(true);
    expect(canReplaceAmazonPurchaseWithZip(block, '999-9999999-9999999')).toBe(
      false,
    );
    expect(canReplaceAmazonPurchaseWithZip('', details.orderId)).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip(`${block}\n${block}`, details.orderId),
    ).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip('[Amazon Order: broken', details.orderId),
    ).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip(
        zip?.replace('12.50)', '12.50) edited'),
        details.orderId,
      ),
    ).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip(
        zip?.replace('- Item', '- '),
        details.orderId,
      ),
    ).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip(
        block.replace(
          '  > First half\n  > continued text\n  > Separate item',
          '  > ',
        ),
        details.orderId,
      ),
    ).toBe(false);
    expect(
      canReplaceAmazonPurchaseWithZip(
        block.replace('Product text:', 'Unknown:'),
        details.orderId,
      ),
    ).toBe(false);
  });

  it('blocks different IDs, malformed markers, ambiguous blocks and invalid details', () => {
    expect(
      planAmazonPdfNotePreview(block, {
        ...details,
        orderId: '999-9999999-9999999',
      }),
    ).toEqual({ status: 'blocked', reason: 'different-order' });
    expect(planAmazonPdfNotePreview('[Amazon Order: unknown', details)).toEqual(
      { status: 'blocked', reason: 'malformed' },
    );
    expect(planAmazonPdfNotePreview(`${block}\n${block}`, details)).toEqual({
      status: 'blocked',
      reason: 'ambiguous',
    });
    expect(
      planAmazonPdfNotePreview('', { ...details, orderId: 'bad\nid' }),
    ).toEqual({ status: 'blocked', reason: 'invalid-details' });
    expect(
      planAmazonPdfNotePreview('', { ...details, orderId: 'unknown' }),
    ).toEqual({ status: 'blocked', reason: 'invalid-details' });
    expect(
      planAmazonPdfNotePreview('', { ...details, productText: [] }),
    ).toEqual({ status: 'blocked', reason: 'invalid-details' });
  });
});
