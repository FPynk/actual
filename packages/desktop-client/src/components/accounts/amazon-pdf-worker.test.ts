import { afterEach, describe, expect, it, vi } from 'vitest';

import { AmazonPdfLayoutError } from './amazon-pdf-geometry';
import { parseAmazonPdfPagesInWorker } from './amazon-pdf-worker';

describe('parseAmazonPdfPagesInWorker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns parsed observations and terminates the worker', async () => {
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      terminate = terminate;
      postMessage() {
        this.onmessage?.({
          data: { ok: true, observations: [] },
        } as MessageEvent);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    await expect(
      parseAmazonPdfPagesInWorker([[]], new AbortController().signal),
    ).resolves.toEqual([]);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('terminates pending analysis immediately when cancelled', async () => {
    const terminate = vi.fn();
    class FakeWorker {
      terminate = terminate;
      postMessage() {
        return undefined;
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController();
    const pending = parseAmazonPdfPagesInWorker([[]], controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('returns a generic failure and terminates when analysis fails', async () => {
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      terminate = terminate;
      postMessage() {
        this.onmessage?.({
          data: { ok: false, message: 'private content' },
        } as MessageEvent);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    await expect(
      parseAmazonPdfPagesInWorker([[]], new AbortController().signal),
    ).rejects.toBeInstanceOf(AmazonPdfLayoutError);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('propagates only the fixed ambiguous-header diagnostic', async () => {
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      terminate = terminate;
      postMessage() {
        this.onmessage?.({
          data: {
            ok: false,
            code: 'ambiguous-header',
            message: 'private content',
          },
        } as MessageEvent);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    await expect(
      parseAmazonPdfPagesInWorker([[]], new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'ambiguous-header',
      message: 'An Amazon order header is incomplete or ambiguous.',
    });
    expect(terminate).toHaveBeenCalledOnce();
  });
});
