import { describe, expect, it } from 'vitest';

import {
  AmazonPdfLayoutError,
  parseAmazonPdfPages,
} from './amazon-pdf-geometry';
import type { AmazonPdfTextItem } from './amazon-pdf-geometry';

function text(text: string, x: number, y: number, height = 6) {
  return { text, x, y, height } satisfies AmazonPdfTextItem;
}

function header(
  y: number,
  suffix: string,
  { date = 'February 29, 2000', total = '$11.00' } = {},
) {
  return [
    text('Order placed', 115, y, 5),
    text(date, 115, y - 8),
    text('Total', 181, y, 5),
    text(total, 181, y - 8),
    text(`Order # 000-0000000-${suffix}`, 418, y, 5),
  ];
}

function product(name: string, x: number, y: number) {
  return [text(name, x, y), text('Buy it again', x + 18, y - 20, 5)];
}

describe('Amazon order-history geometry', () => {
  it('keeps product columns and continuation sheets within the correct order', () => {
    expect(
      parseAmazonPdfPages([
        [
          ...header(600, '0000001'),
          text('French press', 185, 550),
          text('Replacement lid...', 185, 541),
          text('Buy it again', 203, 521, 5),
          text('Buy it again', 521, 600, 5),
        ],
        [
          ...product('Left mug', 134, 750),
          ...product('Right mug', 190, 750),
          ...header(675, '0000002', { total: '$1,145.67' }),
          ...product('Kettle', 185, 630),
        ].reverse(),
      ]),
    ).toEqual([
      {
        orderId: '000-0000000-0000001',
        date: '2000-02-29',
        total: '11.00',
        products: ['French press Replacement lid...', 'Left mug', 'Right mug'],
        status: 'valid',
      },
      {
        orderId: '000-0000000-0000002',
        date: '2000-02-29',
        total: '1145.67',
        products: ['Kettle'],
        status: 'valid',
      },
    ]);
  });

  it('keeps cancelled and invalid observations for duplicate reconciliation', () => {
    expect(
      parseAmazonPdfPages([
        [
          ...header(600, '0000001', { total: '' }),
          text('Cancelled', 115, 555),
          ...header(500, '0000001', { date: 'February 31, 2000' }),
          ...product('Kettle', 185, 450),
        ],
      ]),
    ).toEqual([
      {
        orderId: '000-0000000-0000001',
        date: '2000-02-29',
        total: null,
        products: [],
        status: 'cancelled',
      },
      {
        orderId: '000-0000000-0000001',
        date: null,
        total: '11.00',
        products: ['Kettle'],
        status: 'invalid',
      },
    ]);
  });

  it('does not borrow an amount from a neighbouring order', () => {
    const [first, second] = parseAmazonPdfPages([
      [
        ...header(600, '0000001', { total: '' }),
        ...product('Mug', 185, 550),
        ...header(500, '0000002'),
        ...product('Kettle', 185, 450),
      ],
    ]);
    expect(first).toMatchObject({ total: null, status: 'invalid' });
    expect(second).toMatchObject({ total: '11.00', status: 'valid' });
  });

  it('rejects an orphan continuation instead of borrowing the next order ID', () => {
    expect(() =>
      parseAmazonPdfPages([
        [...product('Orphan product', 185, 750), ...header(600, '0000001')],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('rejects an orphan continuation sheet at the start of a different file', () => {
    expect(() =>
      parseAmazonPdfPages([
        product('Orphan product', 185, 750),
        [...header(600, '0000001'), ...product('Mug', 185, 550)],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('keeps an incomplete order unavailable when one purchase control cannot be resolved', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001'),
        ...product('Mug', 185, 550),
        text('Buy it again', 203, 480),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'invalid',
    });
  });

  it('rejects an ambiguous header rather than absorbing its products into the previous order', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001'),
          ...product('Mug', 185, 550),
          text('Order placed', 115, 500, 5),
          text('Order # missing', 418, 500, 5),
          ...product('Unattributable product', 185, 450),
        ],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('rejects split header runs instead of assigning their products to the preceding order', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001'),
          ...product('Mug', 185, 550),
          text('Order', 115, 500, 5),
          text('placed', 131, 500, 5),
          text('February 28, 2000', 115, 492),
          text('Total', 181, 500, 5),
          text('$24.00', 181, 492),
          text('Order', 418, 500, 5),
          text('#', 435, 500, 5),
          text('000-0000000-0000002', 440, 500, 5),
          ...product('Kettle', 185, 450),
        ],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('rejects an unrelated sheet after a valid Amazon order', () => {
    expect(() =>
      parseAmazonPdfPages([
        [...header(600, '0000001'), ...product('Mug', 185, 550)],
        [text('Unrelated document', 185, 650)],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('rejects unrecognized order labels even when no complete ID survives extraction', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001'),
          ...product('Mug', 185, 550),
          text('Order', 115, 500, 5),
          text('placed', 131, 500, 5),
          text('Order', 418, 500, 5),
          text('#', 435, 500, 5),
          text('000-0000000-', 440, 500, 5),
          text('0000002', 473, 500, 5),
          ...product('Kettle', 185, 450),
        ],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('accepts a supported continuation-only sheet and an order ID in its own run', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001').slice(0, -1),
        text('Order #', 418, 600, 5),
        text('000-0000000-0000001', 441, 600, 5),
        ...product('Mug', 185, 550),
      ],
      product('Kettle', 185, 750),
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      products: ['Mug', 'Kettle'],
      status: 'valid',
    });
  });

  it('keeps a genuine wrap unavailable when the sheet break leaves its first line without a control', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Wireless headphones', 185, 42)],
      product('Blue edition', 185, 750),
    ]);
    expect(order).toMatchObject({
      products: ['Blue edition'],
      status: 'invalid',
    });
  });

  it.each([
    { label: 'no ellipsis', suffix: '' },
    { label: 'three periods', suffix: '...' },
    { label: 'a Unicode ellipsis', suffix: '…' },
  ])(
    'does not merge a title ending with $label into the next product when its control is missing',
    ({ suffix }) => {
      const [order] = parseAmazonPdfPages([
        [
          ...header(120, '0000001'),
          text('Wireless headphones', 185, 50),
          text(`Blue edition${suffix}`, 185, 42),
        ],
        product('Electric kettle', 185, 750),
      ]);
      expect(order).toMatchObject({
        orderId: '000-0000000-0000001',
        products: ['Electric kettle'],
        status: 'invalid',
      });
    },
  );

  it('keeps an order unavailable when a possible title continuation cannot be associated safely', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Wireless headphones', 185, 42)],
      product('Blue edition', 214, 750),
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'invalid',
    });
  });

  it.each([
    { label: 'missing', damagedHeader: [] },
    {
      label: 'fragmented',
      damagedHeader: [
        text('Ord', 115, 500, 5),
        text('er placed', 126, 500, 5),
        text('Ord', 418, 500, 5),
        text('er # 000-0000000-0000002', 430, 500, 5),
      ],
    },
  ])(
    'rejects an unclaimed order-shaped date and total row with $label labels',
    ({ damagedHeader }) => {
      expect(() =>
        parseAmazonPdfPages([
          [
            ...header(600, '0000001'),
            ...product('Mug', 185, 550),
            ...damagedHeader,
            text('Total', 181, 500, 5),
            text('February 28, 2000', 115, 492),
            text('$24.00', 181, 492),
            ...product('Kettle', 185, 450),
          ],
        ]),
      ).toThrow(AmazonPdfLayoutError);
    },
  );

  it('keeps all contiguous PDF text runs of a single product title', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001'),
        { ...text('Wireless', 185, 550), width: 30 },
        { ...text('headphones', 218, 550), width: 33 },
        text('Buy it again', 203, 530, 5),
      ],
    ]);
    expect(order).toMatchObject({
      products: ['Wireless headphones'],
      status: 'valid',
    });
  });

  it('keeps a product with its complete split purchase control', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001'),
        ...product('Mug', 185, 550),
        text('Kettle', 185, 480),
        { ...text('Buy it', 203, 460, 5), width: 15 },
        { ...text('again', 220, 460, 5), width: 14 },
      ],
    ]);
    expect(order).toMatchObject({
      products: ['Mug', 'Kettle'],
      status: 'valid',
    });
  });

  it.each([
    { label: 'a detached minus sign', extra: text('-', 176, 592) },
    { label: 'a competing amount', extra: text('$12.00', 205, 592) },
  ])('rejects a positive total alongside $label', ({ extra }) => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), extra, ...product('Mug', 185, 550)],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      total: null,
      status: 'invalid',
    });
  });

  it('excludes cancellations split into runs emitted in reverse order', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001'),
        { ...text('celled', 129, 572), width: 15 },
        { ...text('Can', 115, 572), width: 13 },
        ...product('Mug', 185, 550),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'cancelled',
    });
  });

  it('keeps an ambiguous cancellation fragment from being a valid purchase', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001'),
        text('Can', 115, 572),
        text('celled', 150, 572),
        ...product('Mug', 185, 550),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'invalid',
    });
  });
});
