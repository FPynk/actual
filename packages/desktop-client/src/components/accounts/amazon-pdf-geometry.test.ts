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

  it('recovers a header from split labels and an exact split ID instead of using the previous order', () => {
    expect(
      parseAmazonPdfPages([
        [
          ...header(600, '0000001'),
          ...product('Mug', 185, 550),
          text('Order', 115, 500, 5),
          text('placed', 131, 500, 5),
          text('February 28, 2000', 115, 492),
          text('To', 181, 500, 5),
          text('tal', 190, 500, 5),
          text('$24.00', 181, 492),
          text('Order', 418, 500, 5),
          text('#', 435, 500, 5),
          text('000-0000000-', 440, 500, 5),
          text('0000002', 483, 500, 5),
          ...product('Kettle', 185, 450),
        ],
      ]),
    ).toMatchObject([
      { orderId: '000-0000000-0000001', products: ['Mug'], status: 'valid' },
      {
        orderId: '000-0000000-0000002',
        date: '2000-02-28',
        total: '24.00',
        products: ['Kettle'],
        status: 'valid',
      },
    ]);
  });

  it.each(
    [
      [
        { ...text('000-0000000-', 418, 776, 5), width: 43 },
        text('0000002', 462, 776, 5),
      ],
      [
        { ...text('000', 418, 776, 5), width: 11 },
        text('-0000000-0000002', 430, 776, 5),
      ],
      [
        { ...text('#', 418, 776, 5), width: 4 },
        { ...text('000-0000000-', 423, 776, 5), width: 43 },
        text('0000002', 467, 776, 5),
      ],
      [
        { ...text('er #', 427, 776, 5), width: 10 },
        { ...text('000-0000000-0000002', 438, 776, 5), width: 42 },
      ],
    ].map(idRuns => ({ idRuns })),
  )(
    'recovers a bare or partial-marker ID only with a corroborating placed label, date and total',
    ({ idRuns }) => {
      expect(
        parseAmazonPdfPages([
          [...header(120, '0000001'), ...product('Mug', 185, 70)],
          [
            text('Ord', 115, 776, 5),
            text('er placed', 126, 776, 5),
            text('February 28, 2000', 115, 768),
            text('Total', 181, 776, 5),
            text('$24.00', 181, 768),
            ...idRuns,
            ...product('Kettle', 185, 750),
          ],
        ]),
      ).toMatchObject([
        { orderId: '000-0000000-0000001', products: ['Mug'], status: 'valid' },
        {
          orderId: '000-0000000-0000002',
          date: '2000-02-28',
          total: '24.00',
          products: ['Kettle'],
          status: 'valid',
        },
      ]);
    },
  );

  it('recovers contiguous date and amount runs using only their extracted text', () => {
    expect(
      parseAmazonPdfPages([
        [
          text('Order placed', 115, 600, 5),
          { ...text('February ', 115, 592), width: 25 },
          text('29, 2000', 140, 592),
          text('Total', 181, 600, 5),
          { ...text('$', 181, 592), width: 3 },
          { ...text('11.', 184, 592), width: 9 },
          text('00', 193, 592),
          text('Order # 000-0000000-0000001', 418, 600, 5),
          ...product('Mug', 185, 550),
        ],
      ]),
    ).toMatchObject([
      {
        orderId: '000-0000000-0000001',
        date: '2000-02-29',
        total: '11.00',
        status: 'valid',
        products: ['Mug'],
      },
    ]);
  });

  it('does not guess a missing decimal digit from split total runs', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001', { total: '$11.' }).map(item =>
            item.text === '$11.' ? { ...item, width: 11 } : item,
          ),
          text('0', 192, 592),
          ...product('Mug', 185, 550),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it('rejects a split date with competing runs at the same position', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001').filter(
            item => item.text !== 'February 29, 2000',
          ),
          { ...text('February ', 115, 592), width: 25 },
          text('29, 2000', 140, 592),
          text('28, 2000', 140, 592),
          ...product('Mug', 185, 550),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it.each(['1', 'or April 1, 2001'])(
    'rejects competing extracted date text after an apparently complete date (%s)',
    extra => {
      expect(() =>
        parseAmazonPdfPages([
          [
            ...header(600, '0000001').map(item =>
              item.text === 'February 29, 2000' ? { ...item, width: 46 } : item,
            ),
            { ...text(extra, 161, 592), width: 2 },
            ...product('Mug', 185, 550),
          ],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it.each([
    { label: 'a bare ID without a total', competing: [], total: '' },
    {
      label: 'two overlapping ID endings',
      competing: [text('0000003', 462, 776, 5)],
      total: '$24.00',
    },
  ])('rejects ambiguous header evidence: $label', ({ competing, total }) => {
    expect(() =>
      parseAmazonPdfPages([
        [...header(120, '0000001'), ...product('Mug', 185, 70)],
        [
          text('Order placed', 115, 776, 5),
          text('February 28, 2000', 115, 768),
          text('Total', 181, 776, 5),
          text(total, 181, 768),
          { ...text('000-0000000-', 418, 776, 5), width: 43 },
          text('0000002', 462, 776, 5),
          ...competing,
          ...product('Kettle', 185, 750),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it.each([
    { priorPageEnd: product('Mug', 185, 70) },
    { priorPageEnd: [text('Wireless headphones', 185, 42)] },
  ])(
    'rejects a new page with only a split order ID surviving from its header',
    ({ priorPageEnd }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(120, '0000001'), ...priorPageEnd],
          [
            { ...text('000-0000000-', 418, 776), width: 43 },
            { ...text('0000002', 462, 776), width: 25 },
            ...product('Electric kettle', 185, 750),
          ],
        ]),
      ).toThrow(AmazonPdfLayoutError);
    },
  );

  it.each([
    {
      label: 'a fragmented placed label',
      damagedMarker: [text('Ord', 115, 776, 5), text('er pla', 126, 776, 5)],
    },
    {
      label: 'an ID prefix',
      damagedMarker: [{ ...text('000-0000000-', 418, 776), width: 43 }],
    },
    {
      label: 'an ID prefix with missing digits and separator',
      damagedMarker: [text('000-00000', 418, 776)],
    },
    {
      label: 'the first three ID digits and separator',
      damagedMarker: [text('000-', 418, 776)],
    },
    {
      label: 'a hash and an ID prefix',
      damagedMarker: [
        text('#', 418, 776, 5),
        text('000-0000000-', 423, 776, 5),
      ],
    },
    {
      label: 'a fragmented marker and partial ID',
      damagedMarker: [
        text('Ord', 418, 776, 5),
        text('er #', 429, 776, 5),
        text('000-0000000-', 445, 776, 5),
      ],
    },
    {
      label: 'a fragmented marker without an ID',
      damagedMarker: [
        text('Ord', 418, 776, 5),
        text('er', 429, 776, 5),
        text('#', 436, 776, 5),
      ],
    },
  ])(
    'does not attribute the next sheet to the prior order when only $label survives',
    ({ damagedMarker }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(120, '0000001'), text('Wireless headphones', 185, 42)],
          [...damagedMarker, ...product('Electric kettle', 185, 750)],
        ]),
      ).toThrow(AmazonPdfLayoutError);
    },
  );

  it('does not interpret a product code or unrelated page text as a damaged right-side header', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), ...product('Mug', 185, 70)],
      [
        text('2024', 418, 776),
        text('Order details', 418, 765),
        text('# 000', 521, 760),
        text('000-0000000-', 521, 765),
        text('0000002', 521, 750),
        ...product('000-0000000-', 185, 750),
      ],
    ]);
    expect(order).toMatchObject({
      status: 'valid',
      orderId: '000-0000000-0000001',
      products: ['Mug', '000-0000000-'],
    });
  });

  it.each([
    'Order',
    '#',
    '# 1',
    '# 12',
    '# 000',
    '# 00-',
    '000-00000000000002',
    '00000000000000002',
  ])(
    'does not assign a later product to the open order when right-header evidence %s survives',
    fragment => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(600, '0000001'), ...product('Mug', 185, 550)],
          [text(fragment, 418, 767, 5), ...product('Kettle', 185, 720)],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it('does not continue the prior order when only an ID suffix survives in the header lane', () => {
    expect(() =>
      parseAmazonPdfPages([
        [...header(600, '0000001'), ...product('Mug', 185, 550)],
        [
          { ...text('0000002', 465, 776, 5), width: 19.46 },
          ...product('Kettle', 185, 750),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it.each([
    { digits: '0000000', x: 446 },
    { digits: '00002', x: 475 },
  ])(
    'rejects $digits in a plausible ID subcolumn at the top of a continuation sheet',
    ({ digits, x }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(600, '0000001'), ...product('Mug', 185, 550)],
          [text(digits, x, 776, 5), ...product('Kettle', 185, 750)],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it('does not treat short unprefixed groups outside plausible header positions as an ID', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      [
        text('0000000', 446, 690, 5),
        text('00002', 475, 688, 5),
        text('00002', 521, 776, 5),
        ...product('Kettle', 185, 750),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Kettle'],
    });
  });

  it.each([
    { digits: '0002', x: 477.78, width: 11.12 },
    { digits: '002', x: 480.56, width: 8.34 },
    { digits: '02', x: 483.34, width: 5.56 },
    { digits: '2', x: 486.12, width: 2.78 },
  ])(
    'rejects the clipped suffix $digits when it ends in the verified ID lane',
    ({ digits, x, width }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(600, '0000001'), ...product('Mug', 185, 550)],
          [
            { ...text(digits, x, 776, 5), width },
            ...product('Kettle', 185, 750),
          ],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it('does not treat the same clipped-length code well below the page header as an ID', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      [
        { ...text('0002', 477.78, 690, 5), width: 11.12 },
        ...product('Kettle', 185, 650),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Kettle'],
    });
  });

  it('preserves a controlled numeric product and different-sized page text below the upper header area', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001').map(item =>
          item.text.startsWith('Order #') ? { ...item, width: 71.42 } : item,
        ),
        ...product('Mug', 185, 550),
      ],
      [
        { ...text('00', 483.66, 676.85, 9), width: 5.76 },
        ...product('05', 185, 650),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', '05'],
    });
  });

  it('ignores unrelated text and measured numbers just outside the first ID group lane', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001').map(item =>
          item.text.startsWith('Order #')
            ? { ...item, width: 71.4226, height: 5.180806 }
            : item,
        ),
        ...product('Mug', 185, 550),
      ],
      [
        { ...text('000', 432.5, 676.84878, 5.180806), width: 8.34 },
        { ...text('Ref', 435.5, 660, 5.180806), width: 8.34 },
        ...product('Kettle', 185, 608),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Kettle'],
    });
  });

  it.each([
    {
      label: 'a split trailing ID group',
      headerText: [
        { ...text('0000', 465, 776, 5), width: 11.12 },
        { ...text('002', 476.12, 776, 5), width: 8.34 },
      ],
    },
    {
      label: 'a clipped six-digit trailing ID group',
      headerText: [{ ...text('000002', 468, 776, 5), width: 16.68 }],
    },
    {
      label: 'a clipped opening marker',
      headerText: [text('Ord', 418, 776, 5)],
    },
  ])(
    'rejects $label instead of assigning the next product to the prior order',
    ({ headerText }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(600, '0000001'), ...product('Mug', 185, 550)],
          [...headerText, ...product('Kettle', 185, 750)],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it('does not assemble isolated short numbers with a large gap into an ID fragment', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      [
        { ...text('0000', 465, 776, 5), width: 11.12 },
        { ...text('002', 488, 776, 5), width: 8.34 },
        ...product('Kettle', 185, 750),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Kettle'],
    });
  });

  it('rejects a surviving top-of-sheet Total label in the verified total column', () => {
    expect(() =>
      parseAmazonPdfPages([
        [...header(600, '0000001'), ...product('Mug', 185, 550)],
        [
          { ...text('Total', 181, 776, 5), width: 13 },
          ...product('Kettle', 184, 767),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it('keeps controlled product text named Total away from the known header column', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      product('Total', 185, 750),
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Total'],
    });
  });

  it('reports a lower orphan Total in the verified total column as ambiguous header evidence', () => {
    expect(() =>
      parseAmazonPdfPages([
        [...header(600, '0000001'), ...product('Mug', 185, 550)],
        [text('Total', 181, 676.85, 5), ...product('Kettle', 185, 608)],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it('retains a controlled product named Total within the lower total column', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      product('Total', 181, 676.85),
    ]);
    expect(order).toMatchObject({
      status: 'valid',
      products: ['Mug', 'Total'],
    });
  });

  it.each([
    { value: '-0000002', x: 462 },
    { value: '–0000002', x: 462 },
    { value: '-0000000', x: 443, width: 21.2 },
    { value: '-0000', x: 443 },
    { value: '0-0000000-0000002', x: 445, width: 43.9 },
    { value: '00-0000000-0000002', x: 442 },
    { value: '0000-0000002', x: 452 },
    { value: '0000000-0000002', x: 440 },
    { value: '000-0000000–0000002', x: 418 },
    { value: 'er #', x: 427 },
  ])(
    'does not continue the prior order when damaged ID evidence $value survives',
    ({ value, x, width }) => {
      expect(() =>
        parseAmazonPdfPages([
          [...header(600, '0000001'), ...product('Mug', 185, 550)],
          [
            { ...text(value, x, 776, 5), width },
            ...product('Kettle', 185, 750),
          ],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    },
  );

  it.each([
    {
      label: 'a corroborated bare ID',
      idRuns: [{ ...text('000-0000000-0000001', 441, 600, 5), width: 47.9 }],
    },
    {
      label: 'a corroborated clipped marker and ID',
      idRuns: [
        { ...text('er #', 427, 600, 5), width: 10 },
        { ...text('000-0000000-0000001', 438, 600, 5), width: 47.9 },
      ],
    },
    {
      label: 'a corroborated bare ID with no measured width',
      idRuns: [text('000-0000000-0000001', 441, 600, 5)],
    },
    {
      label: 'a corroborated bare ID with a wider measured endpoint',
      idRuns: [{ ...text('000-0000000-0000001', 441, 600, 5), width: 60 }],
    },
  ])('uses the actual ID endpoint after recovering $label', ({ idRuns }) => {
    const firstPage = [
      ...header(600, '0000001').slice(0, -1),
      ...idRuns,
      ...product('Mug', 185, 550),
    ];
    const secondPage = product('Kettle', 185, 750);
    expect(
      parseAmazonPdfPages([
        firstPage,
        [text('02', 521, 776, 5), text('02', 483.34, 690, 5), ...secondPage],
      ]),
    ).toMatchObject([
      {
        orderId: '000-0000000-0000001',
        status: 'valid',
        products: ['Mug', 'Kettle'],
      },
    ]);
    for (const width of [5.56, undefined]) {
      expect(() =>
        parseAmazonPdfPages([
          firstPage,
          [{ ...text('02', 483.34, 776, 5), width }, ...secondPage],
        ]),
      ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    }
  });

  it('preserves clipped-ID-shaped item text outside the verified header lane', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      product('0-0000000-0000002', 185, 750),
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', '0-0000000-0000002'],
    });
  });

  it('rejects an explicit complete ID when a competing clipped ID appears earlier in the header lane', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000002').slice(0, -1),
          { ...text('000-00000', 418, 600, 5), width: 30 },
          text('Order # 000-0000000-0000002', 478, 600, 5),
          ...product('Mug', 185, 550),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
  });

  it('does not repair a lookalike separator into an accepted order ID', () => {
    expect(() =>
      parseAmazonPdfPages([
        [
          ...header(600, '0000001').slice(0, -1),
          text('Order # 000-0000000–0000001', 418, 600, 5),
          ...product('Mug', 185, 550),
        ],
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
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
          text('000002', 473, 500, 5),
          ...product('Kettle', 185, 450),
        ],
      ]),
    ).toThrow(AmazonPdfLayoutError);
  });

  it('assumes same-order continuation when the next sheet has no header evidence', () => {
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

  it('retains both sides of a genuine wrap without creating a product', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Wireless headphones', 185, 42)],
      product('Blue edition', 185, 750),
    ]);
    expect(order).toMatchObject({
      products: [],
      status: 'valid',
      unsegmentedProductText: [
        {
          productIndex: 0,
          before: 'Wireless headphones',
          after: 'Blue edition',
        },
      ],
    });
  });

  it.each([
    { first: 'Wireless headphones', second: 'Electric kettle' },
    { first: 'Synthetic item', second: 'Synthetic item' },
  ])(
    'keeps two aligned lanes at the same seam in source order ($first / $second)',
    ({ first, second }) => {
      const [order] = parseAmazonPdfPages([
        [
          ...header(120, '0000001'),
          text(first, 134, 42),
          text(second, 185, 42),
        ],
        [
          ...product('Blue edition', 134, 750),
          ...product('Glass edition', 185, 750),
          ...product('Mug', 185, 680),
          text('Notebook', 185, 42),
        ],
        product('Large edition', 185, 750),
      ]);
      expect(order).toMatchObject({
        orderId: '000-0000000-0000001',
        status: 'valid',
        products: ['Mug'],
        unsegmentedProductText: [
          {
            productIndex: 0,
            before: `${first}\n${second}`,
            after: 'Blue edition\nGlass edition',
          },
          { productIndex: 1, before: 'Notebook', after: 'Large edition' },
        ],
      });
    },
  );

  it.each([
    {
      label: 'an interleaved complete product',
      prefix: [text('Headphones', 134, 42), text('Kettle', 246, 42)],
      row: [
        ...product('Blue edition', 134, 750),
        ...product('Mug', 190, 750),
        ...product('Glass edition', 246, 750),
      ],
    },
    {
      label: 'a missing control',
      prefix: [text('Headphones', 134, 42), text('Kettle', 185, 42)],
      row: [
        ...product('Blue edition', 134, 750),
        text('Glass edition', 185, 750),
      ],
    },
  ])(
    'leaves a multi-lane seam unavailable when there is $label',
    ({ prefix, row }) => {
      const [order] = parseAmazonPdfPages([
        [...header(120, '0000001'), ...prefix],
        [...row, ...header(675, '0000002'), ...product('Mug', 185, 630)],
      ]);
      expect(order.status).toBe('invalid');
      expect(order.unsegmentedProductText).toBeUndefined();
    },
  );

  it.each([
    {
      label: 'the first column',
      prefixX: 185,
      row: [
        ...product('Blue edition', 185, 750),
        ...product('Notebook', 245, 750),
      ],
      pair: { productIndex: 1, before: 'Headphones', after: 'Blue edition' },
    },
    {
      label: 'a later column',
      prefixX: 245,
      row: [
        ...product('Notebook', 185, 750),
        ...product('Blue edition', 245, 750),
      ],
      pair: {
        beforeProductIndex: 1,
        productIndex: 2,
        before: 'Headphones',
        after: 'Blue edition',
      },
    },
  ])(
    'retains the opening row and the unique aligned continuation in $label',
    ({ prefixX, row, pair }) => {
      const [order, nextOrder] = parseAmazonPdfPages([
        [
          ...header(120, '0000001'),
          ...product('Mug', 185, 90),
          text('Headphones', prefixX, 42),
        ],
        [...row, ...header(675, '0000002'), ...product('Kettle', 185, 630)],
      ]);
      expect(order).toMatchObject({
        orderId: '000-0000000-0000001',
        status: 'valid',
        products: ['Mug', 'Notebook'],
        unsegmentedProductText: [pair],
      });
      expect(nextOrder).toMatchObject({
        orderId: '000-0000000-0000002',
        status: 'valid',
        products: ['Kettle'],
      });
    },
  );

  it.each([
    {
      label: 'two products align with the prefix',
      prefix: text('Headphones', 188, 42),
      continuation: [
        ...product('Notebook', 186, 750),
        ...product('Blue edition', 190, 750),
      ],
    },
    {
      label: 'another product has a damaged control',
      prefix: text('Headphones', 185, 42),
      continuation: [
        ...product('Blue edition', 185, 750),
        text('Notebook', 245, 750),
        text('Buy it', 263, 730, 5),
      ],
    },
  ])(
    'does not preserve a continuation pair when $label',
    ({ prefix, continuation }) => {
      const [order, nextOrder] = parseAmazonPdfPages([
        [...header(120, '0000001'), prefix],
        [
          ...continuation,
          ...header(675, '0000002'),
          ...product('Kettle', 185, 630),
        ],
      ]);
      expect(order.status).toBe('invalid');
      expect(order.unsegmentedProductText).toBeUndefined();
      expect(nextOrder).toMatchObject({
        status: 'valid',
        products: ['Kettle'],
      });
    },
  );

  it.each([
    {
      first: 'Wireless ',
      second: 'headphones',
      expected: 'Wireless headphones',
    },
    {
      first: 'Wireless',
      second: ' headphones',
      expected: 'Wireless headphones',
    },
    { first: 'Head', second: 'phones', expected: 'Headphones' },
  ])(
    'preserves the original word boundary in touching runs: "$first" and "$second"',
    ({ first, second, expected }) => {
      const [order] = parseAmazonPdfPages([
        [
          ...header(120, '0000001'),
          { ...text(first, 185, 42), width: 31 },
          text(second, 216, 42),
        ],
        product('Blue edition', 185, 750),
      ]);
      expect(order.unsegmentedProductText).toEqual([
        {
          productIndex: 0,
          before: expected,
          after: 'Blue edition',
        },
      ]);
    },
  );

  it('preserves the full text of both fragments beyond the old preview length', () => {
    const before = 'x'.repeat(300);
    const after = 'y'.repeat(310);
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text(before, 185, 42)],
      product(after, 185, 750),
    ]);
    expect(order).toMatchObject({
      products: [],
      status: 'valid',
      unsegmentedProductText: [{ before, after, productIndex: 0 }],
    });
  });

  it.each([
    { label: 'no ellipsis', suffix: '' },
    { label: 'three periods', suffix: '...' },
    { label: 'a Unicode ellipsis', suffix: '…' },
  ])(
    'retains separate products with $label as unsegmented text across a page seam',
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
        products: [],
        status: 'valid',
        unsegmentedProductText: [
          {
            productIndex: 0,
            before: `Wireless headphones Blue edition${suffix}`,
            after: 'Electric kettle',
          },
        ],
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
    expect(order.unsegmentedProductText).toBeUndefined();
  });

  it('records the insertion index among earlier and later complete products without a page index', () => {
    const [order] = parseAmazonPdfPages([
      [...header(600, '0000001'), ...product('Mug', 185, 550)],
      [...product('Notebook', 185, 750), text('Wireless headphones', 185, 42)],
      [...product('Blue edition', 185, 750), ...product('Kettle', 185, 680)],
    ]);
    expect(order.products).toEqual(['Mug', 'Notebook', 'Kettle']);
    expect(order.unsegmentedProductText).toEqual([
      {
        productIndex: 2,
        before: 'Wireless headphones',
        after: 'Blue edition',
      },
    ]);
  });

  it.each([
    { label: 'before the page edge', first: [text('Headphones', 185, 86)] },
    {
      label: 'alongside another unclaimed product',
      first: [text('Headphones', 185, 42), text('Mug', 245, 42)],
    },
    {
      label: 'after a malformed earlier purchase control',
      first: [text('Buy it', 203, 75, 5), text('Headphones', 185, 42)],
    },
  ])('does not accept unsegmented text $label', ({ first }) => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), ...first],
      product('Blue edition', 185, 750),
    ]);
    expect(order.status).toBe('invalid');
    expect(order.unsegmentedProductText).toBeUndefined();
  });

  it.each([
    {
      label: 'without a suffix control',
      continuation: [text('Blue edition', 185, 750)],
    },
    {
      label: 'below the page edge',
      continuation: product('Blue edition', 185, 690),
    },
    {
      label: 'with a separate unclaimed later item',
      continuation: [
        ...product('Blue edition', 185, 750),
        text('Lost control', 185, 690),
      ],
    },
  ])('does not accept unsegmented text $label', ({ continuation }) => {
    const [order, nextOrder] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
      [
        ...continuation,
        ...header(650, '0000002'),
        ...product('Kettle', 185, 600),
      ],
    ]);
    expect(order.status).toBe('invalid');
    expect(order.unsegmentedProductText).toBeUndefined();
    expect(nextOrder).toMatchObject({ status: 'valid', products: ['Kettle'] });
  });

  it('never borrows the first product below a new order header on the next page', () => {
    const [order, nextOrder] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
      [...header(780, '0000002'), ...product('Blue edition', 185, 750)],
    ]);
    expect(order.status).toBe('invalid');
    expect(order.unsegmentedProductText).toBeUndefined();
    expect(nextOrder).toMatchObject({
      orderId: '000-0000000-0000002',
      status: 'valid',
      products: ['Blue edition'],
    });
  });

  it('does not preserve unverified fragments when the file ends before the next fragment', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
    ]);
    expect(order.status).toBe('invalid');
    expect(order.unsegmentedProductText).toBeUndefined();
  });

  it('preserves two page seams under the same order, around complete products', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(120, '0000001'),
        ...product('Mug', 185, 90),
        text('Headphones', 185, 42),
      ],
      [
        ...product('Blue edition', 185, 750),
        ...product('Kettle', 185, 680),
        text('Notebook', 185, 42),
      ],
      [...product('Large edition', 185, 750), ...product('Pen', 185, 680)],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      status: 'valid',
      products: ['Mug', 'Kettle', 'Pen'],
      unsegmentedProductText: [
        { productIndex: 1, before: 'Headphones', after: 'Blue edition' },
        { productIndex: 2, before: 'Notebook', after: 'Large edition' },
      ],
    });
  });

  it('retains source order when two adjacent fragment pairs share the same insertion index', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
      [...product('Blue edition', 185, 750), text('Notebook', 185, 42)],
      product('Large edition', 185, 750),
    ]);
    expect(order).toMatchObject({
      status: 'valid',
      products: [],
      unsegmentedProductText: [
        { productIndex: 0, before: 'Headphones', after: 'Blue edition' },
        { productIndex: 0, before: 'Notebook', after: 'Large edition' },
      ],
    });
  });

  it('adjusts both fragment slots after removing a previous seam suffix', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
      [...product('Blue edition', 185, 750), text('Notebook', 245, 42)],
      [
        ...product('Mug', 185, 750),
        ...product('Large edition', 245, 750),
        ...product('Pen', 301, 750),
      ],
    ]);
    expect(order).toMatchObject({
      status: 'valid',
      products: ['Mug', 'Pen'],
      unsegmentedProductText: [
        { productIndex: 0, before: 'Headphones', after: 'Blue edition' },
        {
          beforeProductIndex: 0,
          productIndex: 1,
          before: 'Notebook',
          after: 'Large edition',
        },
      ],
    });
  });

  it.each([
    { date: 'February 31, 2000' },
    { total: '$0.00' },
    { total: '-$11.00' },
  ])(
    'does not retain unsegmented text for invalid order fields (%j)',
    fields => {
      const [order] = parseAmazonPdfPages([
        [...header(120, '0000001', fields), text('Headphones', 185, 42)],
        product('Blue edition', 185, 750),
      ]);
      expect(order.status).toBe('invalid');
      expect(order.unsegmentedProductText).toBeUndefined();
    },
  );

  it('keeps cancellation sticky when the order otherwise has supported seam text', () => {
    const [order] = parseAmazonPdfPages([
      [...header(120, '0000001'), text('Headphones', 185, 42)],
      [...product('Blue edition', 185, 750), text('Cancelled', 115, 700)],
    ]);
    expect(order.status).toBe('cancelled');
    expect(order.unsegmentedProductText).toBeUndefined();
  });

  it.each([
    { label: 'missing', damagedHeader: [] },
    {
      label: 'fragmented',
      damagedHeader: [
        text('Ord', 115, 500, 5),
        text('er placed', 126, 500, 5),
        text('Ord', 418, 500, 5),
        text('er # 000-0000000-000002', 430, 500, 5),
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

  it.each([54, 60])(
    'rejects a neighboring product whose purchase control is missing with a left title width of %i',
    width => {
      const page = [
        ...header(600, '0000001'),
        { ...text('Synthetic mug', 185, 550), width },
        text('Buy it again', 203, 530, 5),
        text('Electric kettle', 245, 550),
      ];
      const [incomplete] = parseAmazonPdfPages([page]);
      expect(incomplete.status).toBe('invalid');
      expect(incomplete.products.join(' ')).not.toContain('Electric kettle');
      expect(incomplete.unsegmentedProductText).toBeUndefined();
      const [complete] = parseAmazonPdfPages([
        [...page, text('Buy it again', 263, 530, 5)],
      ]);
      expect(complete).toMatchObject({
        products: ['Synthetic mug', 'Electric kettle'],
        status: 'valid',
      });
    },
  );

  it.each([181, 185])(
    'does not absorb the adjacent product at x=%i within the title alignment tolerance',
    rightTitleX => {
      const page = [
        text('Order placed', 115, 600, 5),
        text('February 29, 2000', 115, 592),
        text('Total', 181, 600, 5),
        text('$11.00', 181, 592),
        text('Order # 000-0000000-0000001', 418, 600, 5.2),
        { ...text('Wireless headphones', 138, 550), width: 45 },
        text('Buy it again', 152, 530, 5),
        { ...text('Electric kettle', rightTitleX, 550), width: 55 },
      ];
      const [incomplete] = parseAmazonPdfPages([page]);
      expect(incomplete.status).toBe('invalid');
      expect(incomplete.products.join(' ')).not.toContain('Electric kettle');
      const [complete] = parseAmazonPdfPages([
        [...page, text('Buy it again', 203, 530, 5)],
      ]);
      expect(complete).toMatchObject({
        products: ['Wireless headphones', 'Electric kettle'],
        status: 'valid',
      });
    },
  );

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
    {
      label: 'an adjacent fullwidth minus suffix',
      extra: text('－', 200, 592),
    },
    {
      label: 'a detached minus sign with a nine-point gap',
      extra: { ...text('-', 170, 592), width: 2 },
    },
    { label: 'an adjacent credit suffix', extra: text('CR', 200, 592) },
    { label: 'an adjacent debit suffix', extra: text('DR', 200, 592) },
    { label: 'an adjacent spaced credit suffix', extra: text('C R', 200, 592) },
    { label: 'an adjacent spaced debit suffix', extra: text('D R', 200, 592) },
    { label: 'a competing amount', extra: text('$12.00', 205, 592) },
  ])('rejects a positive total alongside $label', ({ extra }) => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001').map(item =>
          item.text === '$11.00' ? { ...item, width: 18 } : item,
        ),
        extra,
        ...product('Mug', 185, 550),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      total: null,
      status: 'invalid',
    });
  });

  it('does not interpret a spaced accounting token away from the amount as its sign', () => {
    const [order] = parseAmazonPdfPages([
      [
        ...header(600, '0000001').map(item =>
          item.text === '$11.00' ? { ...item, width: 18 } : item,
        ),
        text('C R', 230, 592),
        ...product('Mug', 185, 550),
      ],
    ]);
    expect(order).toMatchObject({
      orderId: '000-0000000-0000001',
      total: '11.00',
      status: 'valid',
    });
  });

  it.each([
    { firstLetter: 'D', expectedStatus: 'invalid', secondLetterX: 200.2 },
    { firstLetter: 'C', expectedStatus: 'invalid', secondLetterX: 200.2 },
    { firstLetter: 'D', expectedStatus: 'valid', secondLetterX: 230 },
  ])(
    'treats a split $firstLetter/R marker as accounting evidence only when adjacent',
    ({ firstLetter, expectedStatus, secondLetterX }) => {
      const [order] = parseAmazonPdfPages([
        [
          ...header(600, '0000001').map(item =>
            item.text === '$11.00' ? { ...item, width: 16 } : item,
          ),
          { ...text(firstLetter, 197.5, 592), width: 2.5 },
          { ...text('R', secondLetterX, 592), width: 2.5 },
          ...product('Mug', 185, 550),
        ],
      ]);
      expect(order).toMatchObject({
        status: expectedStatus,
        total: expectedStatus === 'valid' ? '11.00' : null,
      });
    },
  );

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
