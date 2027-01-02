import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_AMAZON_PDF_OBSERVATIONS } from './amazon-pdf-batch';
import { AmazonPdfExtractionError } from './amazon-pdf-extraction';
import { AmazonPdfLayoutError } from './amazon-pdf-geometry';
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
const unsegmented = {
  ...order,
  products: [],
  unsegmentedProductText: [
    { productIndex: 0, before: 'Synthetic headphones', after: 'Blue edition' },
    { productIndex: 0, before: 'Synthetic notebook', after: 'Large edition' },
  ],
};
const reconciledUnsegmented = {
  ...order,
  products: [
    'Synthetic headphones',
    'Blue edition',
    'Synthetic notebook',
    'Large edition',
  ],
  hasUnsegmentedProductText: true,
  currency: 'USD',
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

  it('reports an ambiguous header without exposing raw PDF text', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockRejectedValue(
      new AmazonPdfLayoutError('private content', 'ambiguous-header'),
    );
    const result = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(false);
    expect(result.files).toEqual([
      { name: file.name, error: 'ambiguous-header' },
    ]);
    expect(JSON.stringify(result)).not.toContain('private content');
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

  it('preserves unsegmented text and other file errors without exposing skipped records', async () => {
    extract
      .mockRejectedValueOnce(new AmazonPdfExtractionError('no-text'))
      .mockResolvedValueOnce([[]]);
    parse.mockResolvedValue([
      unsegmented,
      {
        ...order,
        orderId: '000-0000000-0000002',
        status: 'invalid',
        products: ['Irrelevant unparsed product'],
      },
    ]);
    const result = await readAmazonPdfBatch(
      [file, file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(false);
    expect(result.orders).toEqual([reconciledUnsegmented]);
    expect(JSON.stringify(result)).not.toContain('Irrelevant unparsed product');
    expect(result.files).toEqual([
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

  it('makes a batch with only unsegmented product text available without a confirmation step', async () => {
    extract.mockResolvedValue([[]]);
    parse.mockResolvedValue([unsegmented]);
    const result = await readAmazonPdfBatch(
      [file],
      'USD',
      new AbortController().signal,
    );
    expect(result.ready).toBe(true);
    expect(result.files[0]).toMatchObject({ validCount: 1, skippedCount: 0 });
    expect(result.orders).toEqual([reconciledUnsegmented]);
    expect(parse).toHaveBeenCalledOnce();
    expect(extract).toHaveBeenCalledOnce();
  });

  it('does not read beyond the twenty-file batch limit', async () => {
    const files = Array.from({ length: MAX_AMAZON_PDF_FILES + 1 }, () => file);
    await expect(
      readAmazonPdfBatch(files, 'USD', new AbortController().signal),
    ).rejects.toThrow();
    expect(extract).not.toHaveBeenCalled();
  });
});
