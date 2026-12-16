import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';

import { amazonExportFiles, readAmazonExport } from './amazon-export';

const orderHeader =
  'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity,Shipping Address';
const order =
  'synthetic-1,USD,"A product, with comma",13.50,2026-11-30T01:29:04Z,2026-12-01,Closed,1,Private address';
const refundHeader =
  'Order ID,Currency,Refund Amount,Refund Date,Payment Status';
const destinationHeader =
  'Order ID,Currency Code,Refund Amount,Refund Destination';

async function makeZip(files: Record<string, string>) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [name, text] of Object.entries(files)) {
    await writer.add(name, new TextReader(text));
  }
  return writer.close();
}

const signal = () => new AbortController().signal;

describe('readAmazonExport', () => {
  it('reads only the three documented CSVs, keeping no address or unused fields', async () => {
    const zip = await makeZip({
      [amazonExportFiles.orders]: [
        orderHeader,
        order,
        order.replace('Closed,1', 'Cancelled,1'),
        order.replace('Closed,1', 'Closed,0'),
      ].join('\n'),
      [amazonExportFiles.refunds]: [
        refundHeader,
        'synthetic-1,USD,13.5,2026-12-03,Completed',
        'synthetic-2,USD,8.25,2026-12-04,Completed',
        'synthetic-3,USD,13.50,2026-12-03,Pending',
      ].join('\n'),
      [amazonExportFiles.destinations]: [
        destinationHeader,
        'synthetic-1,USD,13.50,ElectronicGiftCertificate',
        'synthetic-extra,USD,99.99,ElectronicGiftCertificate',
      ].join('\n'),
      'README.txt': 'ignored',
      'Your Amazon Orders/Delivery Photo.jpg': 'x'.repeat(8 * 1024 * 1024 + 1),
      'unrelated/Order History.csv': 'ignored',
    });

    expect(await readAmazonExport(zip, signal())).toEqual({
      orderItems: [
        {
          orderId: 'synthetic-1',
          currency: 'USD',
          productName: 'A product, with comma',
          total: '13.50',
          orderDate: '2026-11-30T01:29:04Z',
          shipDate: '2026-12-01',
        },
      ],
      refunds: [
        {
          orderId: 'synthetic-1',
          currency: 'USD',
          amount: '13.5',
          date: '2026-12-03',
          destination: 'ElectronicGiftCertificate',
        },
        {
          orderId: 'synthetic-2',
          currency: 'USD',
          amount: '8.25',
          date: '2026-12-04',
          destination: null,
        },
      ],
      hasDestinations: true,
      skipped: { cancelled: 1, zeroQuantity: 1, refunds: 1 },
    });
  });

  it('accepts an orders-only export', async () => {
    const zip = await makeZip({
      [amazonExportFiles.orders]: orderHeader + '\r\n' + order,
    });
    expect(await readAmazonExport(zip, signal())).toMatchObject({
      orderItems: [expect.objectContaining({ orderId: 'synthetic-1' })],
      refunds: null,
      hasDestinations: false,
    });
  });

  it('preserves identical completed refunds without guessing which received the destination', async () => {
    const refund = 'synthetic-1,USD,13.5,2026-12-03,Completed';
    const zip = await makeZip({
      [amazonExportFiles.orders]: orderHeader,
      [amazonExportFiles.refunds]: [refundHeader, refund, refund].join('\n'),
      [amazonExportFiles.destinations]:
        destinationHeader + '\nsynthetic-1,USD,13.50,ElectronicGiftCertificate',
    });
    expect((await readAmazonExport(zip, signal())).refunds).toEqual([
      expect.objectContaining({ destination: null }),
      expect.objectContaining({ destination: null }),
    ]);
  });

  it('rejects invalid ZIPs, wrong folders and missing order columns', async () => {
    await expect(
      readAmazonExport(new Blob(['invalid']), signal()),
    ).rejects.toMatchObject({ code: 'invalid-zip' });
    const unrelated = await makeZip({
      'unrelated/Order History.csv': orderHeader,
    });
    await expect(readAmazonExport(unrelated, signal())).rejects.toMatchObject({
      code: 'missing-orders',
    });
    const invalid = await makeZip({
      [amazonExportFiles.orders]: 'Order ID\nsynthetic-1',
    });
    await expect(readAmazonExport(invalid, signal())).rejects.toMatchObject({
      code: 'orders',
    });
  });

  it('rejects an oversized target file without opening it', async () => {
    const zip = await makeZip({
      [amazonExportFiles.orders]: 'x'.repeat(8 * 1024 * 1024 + 1),
    });
    await expect(readAmazonExport(zip, signal())).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('honors cancellation before returning the parsed result', async () => {
    const zip = await makeZip({ [amazonExportFiles.orders]: orderHeader });
    const controller = new AbortController();
    const result = readAmazonExport(zip, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });
});
