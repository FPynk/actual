import {
  getDocument,
  GlobalWorkerOptions,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export const MAX_AMAZON_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_AMAZON_PDF_PAGES = 50;
export const MAX_AMAZON_PDF_TEXT_CHARACTERS = 1_000_000;
export const MAX_AMAZON_PDF_ITEMS_PER_PAGE = 4000;

export type AmazonPdfExtractedTextItem = {
  text: string;
  x: number;
  y: number;
  height: number;
  width?: number;
};

export class AmazonPdfExtractionError extends Error {
  constructor(
    readonly code:
      | 'too-large'
      | 'too-many-pages'
      | 'too-many-items'
      | 'too-much-text'
      | 'no-text'
      | 'password-protected'
      | 'unreadable',
  ) {
    super(code);
    this.name = 'AmazonPdfExtractionError';
  }
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw new DOMException('PDF processing cancelled', 'AbortError');
  }
}

function waitForAbortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('PDF processing cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

export async function extractAmazonPdfText(
  file: File,
  signal: AbortSignal,
): Promise<AmazonPdfExtractedTextItem[][]> {
  throwIfAborted(signal);
  if (file.size > MAX_AMAZON_PDF_BYTES) {
    throw new AmazonPdfExtractionError('too-large');
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await waitForAbortable(file.arrayBuffer(), signal));
  } catch {
    throwIfAborted(signal);
    throw new AmazonPdfExtractionError('unreadable');
  }
  throwIfAborted(signal);
  if (bytes.byteLength > MAX_AMAZON_PDF_BYTES) {
    throw new AmazonPdfExtractionError('too-large');
  }
  GlobalWorkerOptions.workerSrc = workerUrl;
  let task: ReturnType<typeof getDocument>;
  try {
    task = getDocument({
      data: bytes,
      stopAtErrors: true,
      useWorkerFetch: false,
      disableFontFace: true,
      verbosity: 0,
    });
  } catch {
    throw new AmazonPdfExtractionError('unreadable');
  }
  let destruction: Promise<void> | undefined;
  const destroy = () => (destruction ??= task.destroy());
  const onAbort = () => {
    void destroy().catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const pdf = await waitForAbortable(task.promise, signal);
    throwIfAborted(signal);
    if (pdf.numPages > MAX_AMAZON_PDF_PAGES) {
      throw new AmazonPdfExtractionError('too-many-pages');
    }
    const pages: AmazonPdfExtractedTextItem[][] = [];
    let characterCount = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      throwIfAborted(signal);
      const page = await waitForAbortable(pdf.getPage(pageNumber), signal);
      try {
        const items: AmazonPdfExtractedTextItem[] = [];
        const reader = page.streamTextContent().getReader();
        let complete = false;
        let itemCount = 0;
        try {
          for (;;) {
            const chunk = await waitForAbortable(reader.read(), signal);
            if (chunk.done) {
              complete = true;
              break;
            }
            const content = chunk.value as {
              items: Array<{
                str?: string;
                transform?: number[];
                height?: number;
                width?: number;
              }>;
            };
            if (!Array.isArray(content.items)) {
              throw new AmazonPdfExtractionError('unreadable');
            }
            itemCount += content.items.length;
            if (itemCount > MAX_AMAZON_PDF_ITEMS_PER_PAGE) {
              throw new AmazonPdfExtractionError('too-many-items');
            }
            for (const item of content.items) {
              if (typeof item.str !== 'string') continue;
              characterCount += item.str.length;
              if (characterCount > MAX_AMAZON_PDF_TEXT_CHARACTERS) {
                throw new AmazonPdfExtractionError('too-much-text');
              }
              if (!item.str.trim()) continue;
              const x = item.transform?.[4];
              const y = item.transform?.[5];
              if (
                typeof x !== 'number' ||
                typeof y !== 'number' ||
                typeof item.height !== 'number' ||
                ![x, y, item.height].every(Number.isFinite) ||
                (item.width !== undefined &&
                  (!Number.isFinite(item.width) || item.width < 0))
              ) {
                throw new AmazonPdfExtractionError('unreadable');
              }
              items.push({
                text: item.str,
                x,
                y,
                height: item.height,
                ...(item.width === undefined ? {} : { width: item.width }),
              });
            }
          }
        } finally {
          if (!complete) void reader.cancel().catch(() => undefined);
        }
        pages.push(items);
      } finally {
        page.cleanup();
      }
    }
    if (!characterCount) throw new AmazonPdfExtractionError('no-text');
    return pages;
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof AmazonPdfExtractionError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new AmazonPdfExtractionError('password-protected');
    }
    throw new AmazonPdfExtractionError('unreadable');
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) {
      void destroy().catch(() => undefined);
    } else {
      await destroy().catch(() => undefined);
    }
  }
}
