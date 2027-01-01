import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  extractAmazonPdfText,
  MAX_AMAZON_PDF_BYTES,
  MAX_AMAZON_PDF_ITEMS_PER_PAGE,
} from './amazon-pdf-extraction';

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument,
  GlobalWorkerOptions: { workerSrc: '' },
}));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({
  default: '/assets/pdf.worker.mjs',
}));

function fakePdf(size = 4) {
  return { size, arrayBuffer: async () => new Uint8Array(size).buffer } as File;
}

function textStream(items: unknown[]) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ items });
      controller.close();
    },
  });
}

describe('extractAmazonPdfText', () => {
  beforeEach(() => {
    getDocument.mockReset();
  });

  it('extracts text and positions from local bytes and destroys the worker', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    getDocument.mockReturnValue({
      destroy,
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          streamTextContent: () =>
            textStream([
              {
                str: 'Order placed',
                transform: [1, 0, 0, 1, 10, 20],
                height: 6,
                width: 33,
              },
            ]),
          cleanup: vi.fn(),
        }),
      }),
    });
    expect(
      await extractAmazonPdfText(fakePdf(), new AbortController().signal),
    ).toEqual([[{ text: 'Order placed', x: 10, y: 20, height: 6, width: 33 }]]);
    expect(getDocument.mock.calls[0][0]).toMatchObject({
      stopAtErrors: true,
      useWorkerFetch: false,
      verbosity: 0,
    });
    expect(getDocument.mock.calls[0][0]).not.toHaveProperty('url');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('rejects an oversized file before reading it', async () => {
    await expect(
      extractAmazonPdfText(
        fakePdf(MAX_AMAZON_PDF_BYTES + 1),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(getDocument).not.toHaveBeenCalled();
  });

  it('does not expose errors from a malformed PDF', async () => {
    getDocument.mockImplementation(() => {
      throw new Error('private contents');
    });
    const failure = await extractAmazonPdfText(
      fakePdf(),
      new AbortController().signal,
    ).catch(error => error);
    expect(failure).toMatchObject({
      code: 'unreadable',
      message: 'unreadable',
    });
  });

  it('rejects too many pages and closes the worker', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    getDocument.mockReturnValue({
      destroy,
      promise: Promise.resolve({ numPages: 999 }),
    });
    await expect(
      extractAmazonPdfText(fakePdf(), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'too-many-pages' });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('does not start work when cancelled', async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(
      extractAmazonPdfText(fakePdf(), abort.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getDocument).not.toHaveBeenCalled();
  });

  it('rejects an image-only document without sending its content elsewhere', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    getDocument.mockReturnValue({
      destroy,
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          streamTextContent: () => textStream([]),
          cleanup: vi.fn(),
        }),
      }),
    });
    await expect(
      extractAmazonPdfText(fakePdf(), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'no-text' });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('rejects excess whitespace items while streaming', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    getDocument.mockReturnValue({
      destroy,
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          streamTextContent: () =>
            textStream(
              Array.from({ length: MAX_AMAZON_PDF_ITEMS_PER_PAGE + 1 }, () => ({
                str: ' ',
                transform: [1, 0, 0, 1, 1, 1],
                height: 1,
              })),
            ),
          cleanup: vi.fn(),
        }),
      }),
    });
    await expect(
      extractAmazonPdfText(fakePdf(), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'too-many-items' });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('destroys a pending document when cancelled', async () => {
    const abort = new AbortController();
    const destroy = vi.fn().mockResolvedValue(undefined);
    const promise = new Promise<never>(() => undefined);
    getDocument.mockReturnValue({ destroy, promise });
    const extraction = extractAmazonPdfText(fakePdf(), abort.signal);
    await vi.waitFor(() => expect(getDocument).toHaveBeenCalledOnce());
    abort.abort();
    await expect(extraction).rejects.toMatchObject({ name: 'AbortError' });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('stops waiting for a stalled text stream when cancelled', async () => {
    const abort = new AbortController();
    const destroy = vi.fn().mockResolvedValue(undefined);
    const stream = vi.fn(
      () => new ReadableStream({ pull: () => new Promise(() => undefined) }),
    );
    getDocument.mockReturnValue({
      destroy,
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({ streamTextContent: stream, cleanup: vi.fn() }),
      }),
    });
    const extraction = extractAmazonPdfText(fakePdf(), abort.signal);
    await vi.waitFor(() => expect(stream).toHaveBeenCalledOnce());
    abort.abort();
    await expect(extraction).rejects.toMatchObject({ name: 'AbortError' });
    expect(destroy).toHaveBeenCalledOnce();
  });
});
