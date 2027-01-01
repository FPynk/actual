import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_AMAZON_PDF_OBSERVATIONS } from './amazon-pdf-batch';
import { AmazonPdfExtractionError } from './amazon-pdf-extraction';
import { MAX_AMAZON_PDF_FILES, readAmazonPdfBatch } from './amazon-pdf-import';

const { extract, parse } = vi.hoisted(() => ({
  extract: vi.fn(),
  parse: vi.fn(),
}));
vi.mock('./amazon-pdf-extraction', async importOriginal => {
  const original = await importOriginal();
  return { ...(original as object), extractAmazonPdfText: extract };
});
vi.mock('./amazon-pdf-worker', () => ({ parseAmazonPdfPagesInWorker: parse }));

const order = {
  orderId: '000-0000000-0000001',
  date: '2000-02-29',
  total: '11.00',
  products: ['Synthetic item'],
  status: 'valid' as const,
};
const file = { name: 'synthetic.pdf' } as File;
const reviewable = {
  ...order,
  status: 'invalid' as const,
  products: ['Blue edition'],
  pendingTitleJoin: {
    fromPage: 1,
    productIndex: 0,
    prefix: 'Synthetic headphones',
  },
};

describe('readAmazonPdfBatch', () => {
  beforeEach(() => {
    extract.mockReset();
    parse.mockReset();
  });

  it('deduplicates observations across files and returns no raw documents', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockResolvedValue([order]);
    const result = await readAmazonPdfBatch(
      [file, file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(true);
    expect(result.orders).toHaveLength(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.files).toEqual([
      expect.objectContaining({ validCount: 1, duplicateCount: 0 }),
      expect.objectContaining({ validCount: 0, duplicateCount: 1 }),
    ]);
    expect(JSON.stringify(result)).not.toContain('rawText');
  });

  it('keeps failures visible and prevents a partial batch from being ready', async () => {
    extract
      .mockResolvedValueOnce([[]])
      .mockRejectedValueOnce(new AmazonPdfExtractionError('no-text'));
    parse.mockResolvedValue([order]);
    const result = await readAmazonPdfBatch(
      [file, file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(false);
    expect(result.files[1]).toEqual({
      name: 'synthetic.pdf',
      error: 'no-text',
    });
    expect(result.orders).toHaveLength(1);
  });

  it('does not mark a batch ready when it has no available orders', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockResolvedValue([{ ...order, status: 'cancelled' }]);
    const result = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    expect(result.orders).toEqual([]);
    expect(result.ready).toBe(false);
  });

  it('stops on cancellation instead of continuing with later files', async () => {
    const abort = new AbortController();
    extract.mockImplementation(async () => {
      abort.abort();
      throw new DOMException('Cancelled', 'AbortError');
    });
    await expect(
      readAmazonPdfBatch([file, file], 'USD', abort.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(extract).toHaveBeenCalledOnce();
  });

  it('requires a currency before reading any file', async () => {
    await expect(
      readAmazonPdfBatch([file], '', new AbortController().signal),
    ).rejects.toThrow();
    expect(extract).not.toHaveBeenCalled();
  });

  it('reports an overflowing file instead of accumulating its records', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockResolvedValue(
      Array.from({ length: MAX_AMAZON_PDF_OBSERVATIONS + 1 }, () => order),
    );
    const result = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(false);
    expect(result.files[0]).toEqual({
      name: 'synthetic.pdf',
      error: 'too-many-orders',
    });
    expect(result.orders).toEqual([]);
  });

  it('uses the original file index and preserves other file errors after review', async () => {
    extract
      .mockRejectedValueOnce(new AmazonPdfExtractionError('no-text'))
      .mockResolvedValueOnce([[]]);
    parse.mockResolvedValue([
      reviewable,
      {
        ...order,
        orderId: '000-0000000-0000002',
        status: 'invalid',
        products: ['Irrelevant unparsed product'],
      },
    ]);
    const before = await readAmazonPdfBatch(
      [file, file],
      'USD',
      new AbortController().signal,
    );
    expect(before.orders).toEqual([]);
    expect(before.ready).toBe(false);
    expect(before.pendingTitleJoins).toEqual([
      {
        ...reviewable.pendingTitleJoin,
        fileIndex: 1,
        orderId: order.orderId,
        suffix: 'Blue edition',
      },
    ]);
    expect(JSON.stringify(before)).not.toContain('Irrelevant unparsed product');
    const after = before.confirmTitleJoin(before.pendingTitleJoins[0]);
    expect(after.ready).toBe(false);
    expect(after.orders).toEqual([
      {
        ...order,
        products: ['Synthetic headphones Blue edition'],
        currency: 'USD',
      },
    ]);
    expect(after.pendingTitleJoins).toEqual([]);
    expect(after.files).toEqual([
      { name: file.name, error: 'no-text' },
      {
        name: file.name,
        observations: 2,
        validCount: 1,
        skippedCount: 1,
        duplicateCount: 0,
        conflictingCount: 0,
      },
    ]);
  });

  it('recomputes readiness without mutating or rereading the original batch', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockResolvedValue([reviewable]);
    const before = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    const candidate = before.pendingTitleJoins[0];
    expect(before.ready).toBe(false);
    const after = before.confirmTitleJoin(candidate);
    expect(after.ready).toBe(true);
    expect(after.files[0]).toMatchObject({ validCount: 1, skippedCount: 0 });
    expect(before.files[0]).toMatchObject({ validCount: 0, skippedCount: 1 });
    expect(before.orders).toEqual([]);
    expect(parse).toHaveBeenCalledOnce();
    expect(extract).toHaveBeenCalledOnce();
    const reread = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    expect(reread.ready).toBe(false);
    expect(() => reread.confirmTitleJoin(candidate)).toThrow();
  });

  it('does not read beyond the twenty-file batch limit', async () => {
    const files = Array.from({ length: MAX_AMAZON_PDF_FILES + 1 }, () => file);
    await expect(
      readAmazonPdfBatch(files, 'USD', new AbortController().signal),
    ).rejects.toThrow();
    expect(extract).not.toHaveBeenCalled();
  });
});
