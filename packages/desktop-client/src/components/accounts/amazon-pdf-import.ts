import {
  MAX_AMAZON_PDF_OBSERVATIONS,
  reconcileAmazonPdfOrders,
} from './amazon-pdf-batch';
import {
  AmazonPdfExtractionError,
  extractAmazonPdfText,
} from './amazon-pdf-extraction';
import { AmazonPdfLayoutError } from './amazon-pdf-geometry';
import type { AmazonPdfOrderObservation } from './amazon-pdf-geometry';
import { parseAmazonPdfPagesInWorker } from './amazon-pdf-worker';

export const MAX_AMAZON_PDF_FILES = 20;

type ParsedAmazonPdfFile =
  | { name: string; records: AmazonPdfOrderObservation[] }
  | { name: string; error: string };

export async function readAmazonPdfBatch(
  files: readonly File[],
  currency: string,
  signal: AbortSignal,
) {
  reconcileAmazonPdfOrders([], currency);
  if (!files.length || files.length > MAX_AMAZON_PDF_FILES) {
    throw new Error('Choose between one and twenty PDF files');
  }
  const results: ParsedAmazonPdfFile[] = [];
  const observations: AmazonPdfOrderObservation[] = [];
  for (const file of files) {
    if (signal.aborted) {
      throw new DOMException('PDF processing cancelled', 'AbortError');
    }
    try {
      const pages = await extractAmazonPdfText(file, signal);
      if (signal.aborted) {
        throw new DOMException('PDF processing cancelled', 'AbortError');
      }
      const fileOrders = await parseAmazonPdfPagesInWorker(pages, signal);
      if (
        observations.length + fileOrders.length >
        MAX_AMAZON_PDF_OBSERVATIONS
      ) {
        results.push({ name: file.name, error: 'too-many-orders' });
        continue;
      }
      observations.push(...fileOrders);
      results.push({ name: file.name, records: fileOrders });
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        throw new DOMException('PDF processing cancelled', 'AbortError');
      }
      results.push({
        name: file.name,
        error:
          error instanceof AmazonPdfExtractionError
            ? error.code
            : error instanceof AmazonPdfLayoutError
              ? (error.code ?? 'unsupported-layout')
              : 'unreadable',
      });
    }
  }
  const reconciliation = reconcileAmazonPdfOrders(observations, currency);
  const accepted = new Set(reconciliation.orders.map(order => order.orderId));
  const conflicts = new Set(reconciliation.conflictingOrderIds);
  const seen = new Set<string>();
  const diagnostics = results.map(result => {
    if ('error' in result) return result;
    let validCount = 0;
    let skippedCount = 0;
    let duplicateCount = 0;
    const fileConflicts = new Set<string>();
    for (const record of result.records) {
      if (conflicts.has(record.orderId)) {
        fileConflicts.add(record.orderId);
      } else if (seen.has(record.orderId)) {
        duplicateCount++;
      } else {
        seen.add(record.orderId);
        if (accepted.has(record.orderId)) validCount++;
        else skippedCount++;
      }
    }
    return {
      name: result.name,
      observations: result.records.length,
      validCount,
      skippedCount,
      duplicateCount,
      conflictingCount: fileConflicts.size,
    };
  });
  return {
    files: diagnostics,
    ready:
      results.every(result => !('error' in result)) &&
      reconciliation.orders.length > 0,
    ...reconciliation,
  };
}
