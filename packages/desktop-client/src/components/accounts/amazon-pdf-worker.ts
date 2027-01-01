import { AmazonPdfLayoutError } from './amazon-pdf-geometry';
import type {
  AmazonPdfOrderObservation,
  AmazonPdfTextItem,
} from './amazon-pdf-geometry';

export function parseAmazonPdfPagesInWorker(
  pages: AmazonPdfTextItem[][],
  signal: AbortSignal,
): Promise<AmazonPdfOrderObservation[]> {
  if (signal.aborted) {
    return Promise.reject(
      new DOMException('PDF processing cancelled', 'AbortError'),
    );
  }
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(
        new URL('./amazon-pdf-geometry.worker.ts', import.meta.url),
        { type: 'module' },
      );
    } catch {
      reject(new AmazonPdfLayoutError('PDF layout unavailable'));
      return;
    }
    let settled = false;
    const finish = (
      error?: Error,
      observations?: AmazonPdfOrderObservation[],
    ) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      worker.terminate();
      if (error) reject(error);
      else resolve(observations ?? []);
    };
    const onAbort = () =>
      finish(new DOMException('PDF processing cancelled', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = event => {
      if (event.data?.ok === true && Array.isArray(event.data.observations)) {
        finish(undefined, event.data.observations);
      } else if (event.data?.code === 'ambiguous-header') {
        finish(
          new AmazonPdfLayoutError(
            'An Amazon order header is incomplete or ambiguous.',
            'ambiguous-header',
          ),
        );
      } else {
        finish(new AmazonPdfLayoutError('PDF layout unavailable'));
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      finish(new AmazonPdfLayoutError('PDF layout unavailable'));
    };
    worker.onmessageerror = () =>
      finish(new AmazonPdfLayoutError('PDF layout unavailable'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    try {
      worker.postMessage(pages);
    } catch {
      finish(new AmazonPdfLayoutError('PDF layout unavailable'));
    }
  });
}
