import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';
import { extractAmazonPdfText } from './amazon-pdf-extraction';
import {
  AmazonPdfLayoutError,
  parseAmazonPdfPages,
} from './amazon-pdf-geometry';

vi.hoisted(() => {
  Object.assign(globalThis, { DOMMatrix: class DOMMatrix {} });
});

async function extractSyntheticOrderHistory(
  fixture = 'synthetic-amazon-history.pdf',
) {
  const workerModule = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
  const worker = await import(/* @vite-ignore */ workerModule);
  Object.assign(globalThis, { pdfjsWorker: worker });
  const bytes = await readFile(
    path.join(process.cwd(), 'src/components/accounts/__fixtures__', fixture),
  );
  const file = {
    size: bytes.length,
    arrayBuffer: async () => Uint8Array.from(bytes).buffer,
  } as File;
  return extractAmazonPdfText(file, new AbortController().signal);
}

it('preserves split PDF product text under its original order without assigning an item count', async () => {
  const pages = await extractSyntheticOrderHistory(
    'synthetic-amazon-wrapped-title.pdf',
  );
  expect(
    pages[0].some(item => item.text.trim() === 'Item 04' && item.y < 60),
  ).toBe(true);
  expect(pages[1].some(item => item.text.trim() === 'continuation')).toBe(true);
  const observations = parseAmazonPdfPages(pages);
  expect(observations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        orderId: '000-0000000-0000004',
        status: 'valid',
        products: [],
        unsegmentedProductText: [
          {
            productIndex: 0,
            before: 'Item 04 Variant',
            after: 'continuation Variant',
          },
        ],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000003',
        status: 'valid',
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000002',
        status: 'cancelled',
      }),
    ]),
  );
  const result = reconcileAmazonPdfOrders(observations, 'USD');
  expect(
    result.orders.find(order => order.orderId === '000-0000000-0000004'),
  ).toMatchObject({
    date: '2000-02-26',
    total: '14.00',
    currency: 'USD',
    products: [],
    unsegmentedProductText: [
      {
        productIndex: 0,
        before: 'Item 04 Variant',
        after: 'continuation Variant',
      },
    ],
  });
  expect(
    parseAmazonPdfPages([pages[0]]).find(
      order => order.orderId === '000-0000000-0000004',
    ),
  ).toMatchObject({ status: 'invalid' });
  expect(() => parseAmazonPdfPages([pages[1]])).toThrow(AmazonPdfLayoutError);
});

it('keeps separate adjacent products as order text without using the page number for deduplication', async () => {
  const [firstPage, secondPage] = await extractSyntheticOrderHistory(
    'synthetic-amazon-wrapped-title.pdf',
  );
  // The flattened layout is the same whether these are separate products or a wrap.
  const pages = [
    firstPage.map(item => {
      if (Math.abs(item.x - 185) > 1 || item.y >= 60) return item;
      return {
        ...item,
        text: item.text.trim() === 'Item 04' ? 'Glass water' : 'pitcher',
      };
    }),
    secondPage.map(item => {
      if (Math.abs(item.x - 185) > 1 || item.y <= 740) return item;
      return {
        ...item,
        text: item.text.trim() === 'continuation' ? 'Cotton tea' : 'towel',
      };
    }),
  ];

  const orderId = '000-0000000-0000004';
  const leadingPage = firstPage.filter(item => item.y > 520);
  const matchingObservations = [pages, [leadingPage, ...pages]].flatMap(
    orderPages =>
      parseAmazonPdfPages(orderPages).filter(
        order => order.orderId === orderId,
      ),
  );
  expect(matchingObservations).toHaveLength(2);
  const result = reconcileAmazonPdfOrders(matchingObservations, 'USD');
  expect(result.duplicateCount).toBe(1);
  expect(result.conflictingOrderIds).toEqual([]);
  expect(result.orders).toEqual([
    {
      orderId,
      status: 'valid',
      date: '2000-02-26',
      total: '14.00',
      currency: 'USD',
      products: [],
      unsegmentedProductText: [
        {
          productIndex: 0,
          before: 'Glass water pitcher',
          after: 'Cotton tea towel',
        },
      ],
    },
  ]);
});

it('keeps two independent seams from extracted PDF text in order through reconciliation', async () => {
  const [firstPage, secondPage] = await extractSyntheticOrderHistory(
    'synthetic-amazon-wrapped-title.pdf',
  );
  const topFragment = secondPage.filter(item => item.y > 700);
  const secondBottomFragment = firstPage
    .filter(item => Math.abs(item.x - 185) < 1 && item.y < 60)
    .map(item => ({
      ...item,
      text: item.text.trim() === 'Item 04' ? 'Synthetic pencil' : 'Graphite',
    }));
  const thirdPage = topFragment.map(item => ({
    ...item,
    text: item.text.trim() === 'continuation' ? 'Hard graphite' : item.text,
  }));
  const observations = parseAmazonPdfPages([
    firstPage,
    [...topFragment, ...secondBottomFragment],
    thirdPage,
  ]);
  const orderId = '000-0000000-0000004';
  const orders = reconcileAmazonPdfOrders(observations, 'USD').orders;
  expect(orders.find(order => order.orderId === orderId)).toMatchObject({
    orderId,
    date: '2000-02-26',
    total: '14.00',
    products: [],
    unsegmentedProductText: [
      {
        productIndex: 0,
        before: 'Item 04 Variant',
        after: 'continuation Variant',
      },
      {
        productIndex: 0,
        before: 'Synthetic pencil Graphite',
        after: 'Hard graphite Variant',
      },
    ],
  });
});

it('recovers a fragmented header in extracted PDF text without changing either neighboring order', async () => {
  const [firstPage, secondPage] = await extractSyntheticOrderHistory();
  const marker = secondPage.find(
    item => item.text.trim() === 'Order # 000-0000000-0000005',
  );
  if (!marker) throw new Error('Expected the synthetic reference header');
  const fragmentedPage = secondPage.flatMap(item => {
    if (item === marker) {
      return [
        { ...item, text: 'Ord', width: 10 },
        { ...item, text: 'er # ', x: item.x + 10, width: 13 },
        { ...item, text: '000-0000000-', x: item.x + 23, width: 42 },
        { ...item, text: '0000005', x: item.x + 65, width: 18 },
      ];
    }
    if (
      Math.abs(item.y - marker.y) < 1 &&
      item.text.trim() === 'Order placed'
    ) {
      return [
        { ...item, text: 'Or', width: 6 },
        { ...item, text: 'der placed', x: item.x + 6, width: 23 },
      ];
    }
    return [item];
  });
  expect(fragmentedPage).toHaveLength(secondPage.length + 4);
  expect(parseAmazonPdfPages([firstPage, fragmentedPage])).toEqual(
    parseAmazonPdfPages([firstPage, secondPage]),
  );
});

it('does not assign PDF products to the prior order when only a hash and short ID fragment survive', async () => {
  const [firstPage, secondPage] = await extractSyntheticOrderHistory();
  const marker = secondPage.find(
    item => item.text.trim() === 'Order # 000-0000000-0000005',
  );
  if (!marker) throw new Error('Expected the synthetic reference header');
  const damagedPage = secondPage.filter(
    item => item.y > marker.y + 2 || item.y < marker.y - 14,
  );
  damagedPage.push({ ...marker, text: '# 000', x: 434, width: 14 });
  expect(damagedPage.some(item => item.text.trim() === 'Item 06')).toBe(true);
  expect(() => parseAmazonPdfPages([firstPage, damagedPage])).toThrow(
    expect.objectContaining({ code: 'ambiguous-header' }),
  );
});

it.each([
  { label: 'terminal digits', text: '05', x: undefined, width: 5.56 },
  {
    label: 'an interior final-group fragment',
    text: '00',
    x: 480.781,
    width: 5.7611,
  },
  {
    label: 'a middle group with its separator',
    text: '-0000000',
    x: 444,
    width: 21.11,
  },
  {
    label: 'a middle group without its separator',
    text: '0000000',
    x: 446,
    width: 19.46,
  },
  {
    label: 'the complete first digit group',
    text: '000',
    x: 437.1,
    width: 8.34,
  },
  {
    label: 'two first-group digits with their separator',
    text: '00-',
    x: 439.883724544,
    width: 7.48626467,
  },
  {
    label: 'one first-group digit with its separator',
    text: '0-',
    x: 442.66,
    width: 4.70626467,
  },
  {
    label: 'digits on both sides of the first separator',
    text: '00-000',
    x: 439.883724544,
    width: 16.127849078,
  },
  {
    label: 'digits on both sides of the second separator',
    text: '000000-00',
    x: 448.78,
    width: 23.89,
  },
])(
  'rejects $label on a lower header row without treating a sidebar number as one',
  async ({ text, x, width }) => {
    const [firstPage, secondPage] = await extractSyntheticOrderHistory();
    const marker = secondPage.find(
      item => item.text.trim() === 'Order # 000-0000000-0000005',
    );
    if (!marker?.width) throw new Error('Expected a measured synthetic header');
    expect(marker.y).toBeLessThan(700);
    const damagedPage = secondPage.filter(
      item => item.y > marker.y + 2 || item.y < marker.y - 14,
    );
    const fragment = {
      ...marker,
      text,
      x: x ?? marker.x + marker.width - width,
      width,
    };
    expect(damagedPage.some(item => item.text.trim() === 'Item 06')).toBe(true);
    expect(() =>
      parseAmazonPdfPages([firstPage, [...damagedPage, fragment]]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous-header' }));
    const orders = parseAmazonPdfPages([
      firstPage,
      [...damagedPage, { ...fragment, x: 521 }],
    ]);
    expect(
      orders.find(order => order.orderId === '000-0000000-0000004'),
    ).toMatchObject({
      status: 'valid',
      products: expect.arrayContaining([
        'Item 06 Variant...',
        'Item 09 Variant...',
      ]),
    });
  },
);

it('extracts synthetic multi-page orders and excludes incomplete and cancelled records', async () => {
  const pages = await extractSyntheticOrderHistory();
  const observations = parseAmazonPdfPages(pages);
  expect(observations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        orderId: '000-0000000-0000001',
        date: '2000-02-29',
        total: '11.00',
        status: 'valid',
        products: ['Item 01 Variant...'],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000003',
        date: '2000-02-27',
        total: '13.00',
        status: 'valid',
        products: ['Item 03 Variant...'],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000004',
        date: '2000-02-26',
        total: '14.00',
        status: 'valid',
        products: ['Item 04 Variant...', 'Item 05 Variant'],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000005',
        date: '2000-02-25',
        total: '15.00',
        status: 'valid',
        products: [
          'Item 06 Variant...',
          'Item 07 Variant...',
          'Item 08 Variant...',
          'Item 09 Variant...',
        ],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000006',
        date: '2000-02-24',
        total: '16.00',
        status: 'valid',
        products: ['Item 10 Variant...'],
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000002',
        date: '2000-02-28',
        status: 'cancelled',
      }),
      expect.objectContaining({
        orderId: '000-0000000-0000007',
        date: '2000-02-23',
        status: 'invalid',
      }),
    ]),
  );
  expect(observations).toHaveLength(7);
});

it.each([
  { product: 'Item 06', x: 203, y: 585 },
  { product: 'Item 07', x: 152, y: 411 },
])(
  'excludes an order when the visible title of $product has no purchase control',
  async ({ x, y }) => {
    const [firstPage, secondPage] = await extractSyntheticOrderHistory();
    const damagedPage = secondPage.filter(
      item =>
        item.text.trim() !== 'Buy it again' ||
        Math.abs(item.x - x) > 1 ||
        Math.abs(item.y - y) > 1,
    );
    expect(damagedPage).toHaveLength(secondPage.length - 1);
    const orders = parseAmazonPdfPages([firstPage, damagedPage]);
    expect(orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderId: '000-0000000-0000005',
          status: 'invalid',
        }),
        expect.objectContaining({
          orderId: '000-0000000-0000006',
          status: 'valid',
          products: ['Item 10 Variant...'],
        }),
      ]),
    );
  },
);

it('excludes an order when a wide title would absorb its neighboring product with a missing control', async () => {
  const [firstPage, secondPage] = await extractSyntheticOrderHistory();
  const damagedPage = secondPage
    .filter(
      item =>
        item.text.trim() !== 'Buy it again' ||
        Math.abs(item.x - 208) > 1 ||
        Math.abs(item.y - 411) > 1,
    )
    .map(item =>
      Math.abs(item.x - 134) < 1 && item.y >= 440 && item.y <= 460
        ? {
            ...item,
            text:
              item.y > 450 ? 'Synthetic headphones' : 'Blue headphones edition',
            width: 54,
          }
        : item,
    );
  expect(damagedPage).toHaveLength(secondPage.length - 1);
  expect(damagedPage.filter(item => item.width === 54)).toHaveLength(2);
  const orders = parseAmazonPdfPages([firstPage, damagedPage]);
  expect(
    orders.find(order => order.orderId === '000-0000000-0000005'),
  ).toMatchObject({
    status: 'invalid',
  });
  expect(
    orders.find(order => order.orderId === '000-0000000-0000006'),
  ).toMatchObject({
    status: 'valid',
    products: ['Item 10 Variant...'],
  });
});
