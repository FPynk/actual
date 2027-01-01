import { parseAmazonPdfPages } from './amazon-pdf-geometry';
import type { AmazonPdfTextItem } from './amazon-pdf-geometry';

self.onmessage = (event: MessageEvent<AmazonPdfTextItem[][]>) => {
  try {
    self.postMessage({
      ok: true,
      observations: parseAmazonPdfPages(event.data),
    });
  } catch {
    self.postMessage({ ok: false });
  }
};
