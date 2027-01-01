import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

import { reconcileAmazonPdfOrders } from './amazon-pdf-batch';
import { extractAmazonPdfText } from './amazon-pdf-extraction';
import { parseAmazonPdfPages } from './amazon-pdf-geometry';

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

it('restores a split PDF title under its original order only after confirmation', async () => {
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
        status: 'invalid',
        pendingTitleJoin: {
          fromPage: 1,
          productIndex: 0,
          prefix: 'Item 04 Variant',
        },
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
  const before = reconcileAmazonPdfOrders(observations, 'USD');
  expect(before.orders.map(order => order.orderId)).not.toContain(
    '000-0000000-0000004',
  );
  expect(before.pendingTitleJoins).toEqual([
    {
      fileIndex: 0,
      orderId: '000-0000000-0000004',
      fromPage: 1,
      productIndex: 0,
      prefix: 'Item 04 Variant',
      suffix: 'continuation Variant',
    },
  ]);
  const after = before.confirmTitleJoin(before.pendingTitleJoins[0]);
  expect(
    after.orders.find(order => order.orderId === '000-0000000-0000004'),
  ).toMatchObject({ products: ['Item 04 Variant continuation Variant'] });
  expect(after.pendingTitleJoins).toEqual([]);
});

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
