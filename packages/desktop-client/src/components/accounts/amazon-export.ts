import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { parse } from 'csv-parse/browser/esm/sync';

export const amazonExportFiles = {
  orders: 'Your Amazon Orders/Order History.csv',
  refunds: 'Your Returns & Refunds/Refund Details.csv',
  destinations:
    'Additional Data/Your Orders.Returns.1/Your Orders.Returns.1.csv',
} as const;

const maxArchiveBytes = 500 * 1024 * 1024;
const maxCsvBytes = 8 * 1024 * 1024;
const maxEntries = 20_000;
const maxRows = 50_000;

type CsvKind = keyof typeof amazonExportFiles;
const csvKinds = ['orders', 'refunds', 'destinations'] satisfies CsvKind[];
type ExportErrorCode = 'invalid-zip' | 'too-large' | 'missing-orders' | CsvKind;

export class AmazonExportError extends Error {
  constructor(readonly code: ExportErrorCode) {
    super(code);
  }
}

type OrderItem = {
  orderId: string;
  currency: string;
  productName: string;
  total: string;
  orderDate: string;
  shipDate: string;
};

type Refund = {
  orderId: string;
  currency: string;
  amount: string;
  date: string;
  destination: string | null;
};

export type AmazonExport = {
  orderItems: OrderItem[];
  refunds: Refund[] | null;
  hasDestinations: boolean;
  skipped: { cancelled: number; zeroQuantity: number; refunds: number };
};

const columns = {
  orders: [
    'Order ID',
    'Currency',
    'Product Name',
    'Total Amount',
    'Order Date',
    'Ship Date',
    'Order Status',
    'Original Quantity',
  ],
  refunds: [
    'Order ID',
    'Currency',
    'Refund Amount',
    'Refund Date',
    'Payment Status',
  ],
  destinations: [
    'Order ID',
    'Currency Code',
    'Refund Amount',
    'Refund Destination',
  ],
} satisfies Record<CsvKind, string[]>;

function readCsv(kind: CsvKind, bytes: Uint8Array) {
  const requiredColumns = columns[kind];
  let foundHeader = false;
  const rows = parse<Record<string, string>>(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      max_record_size: 128 * 1024,
      columns(header: string[]) {
        if (
          requiredColumns.some(
            name => header.filter(value => value === name).length !== 1,
          )
        ) {
          throw new AmazonExportError(kind);
        }
        foundHeader = true;
        return header.map(name =>
          requiredColumns.includes(name) ? name : false,
        );
      },
      on_record(row: Record<string, string>, { records }) {
        if (records > maxRows) throw new AmazonExportError(kind);
        return row;
      },
    },
  );
  if (!foundHeader) throw new AmazonExportError(kind);
  return rows;
}

function refundKey(orderId: string, currency: string, amount: string) {
  return JSON.stringify([orderId, currency, Number(amount)]);
}

function parseAmazonExport(
  rows: Partial<Record<CsvKind, ReturnType<typeof readCsv>>>,
): AmazonExport {
  const skipped = { cancelled: 0, zeroQuantity: 0, refunds: 0 };
  const orderItems: OrderItem[] = [];
  for (const row of rows.orders ?? []) {
    if (/^cancell?ed$/i.test(row['Order Status'])) {
      skipped.cancelled++;
      continue;
    }
    if (/^0+$/.test(row['Original Quantity'])) {
      skipped.zeroQuantity++;
      continue;
    }
    orderItems.push({
      orderId: row['Order ID'],
      currency: row.Currency,
      productName: row['Product Name'],
      total: row['Total Amount'],
      orderDate: row['Order Date'],
      shipDate: row['Ship Date'],
    });
  }

  const refunds =
    rows.refunds?.flatMap(row => {
      if (
        !/^completed$/i.test(row['Payment Status']) ||
        !row['Order ID'] ||
        !row.Currency ||
        !/^\d+(?:\.\d+)?$/.test(row['Refund Amount']) ||
        Number(row['Refund Amount']) <= 0 ||
        !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(row['Refund Date']) ||
        !Number.isFinite(Date.parse(row['Refund Date']))
      ) {
        skipped.refunds++;
        return [];
      }
      return [
        {
          orderId: row['Order ID'],
          currency: row.Currency,
          amount: row['Refund Amount'],
          date: row['Refund Date'],
          destination: null,
        } satisfies Refund,
      ];
    }) ?? null;

  const destinationByKey = new Map<string, string | null>();
  for (const row of rows.destinations ?? []) {
    const key = refundKey(
      row['Order ID'],
      row['Currency Code'],
      row['Refund Amount'],
    );
    destinationByKey.set(
      key,
      destinationByKey.has(key) ? null : row['Refund Destination'] || null,
    );
  }
  const refundCounts = new Map<string, number>();
  for (const refund of refunds ?? []) {
    const key = refundKey(refund.orderId, refund.currency, refund.amount);
    refundCounts.set(key, (refundCounts.get(key) ?? 0) + 1);
  }

  return {
    orderItems,
    refunds:
      refunds?.map(refund => {
        const key = refundKey(refund.orderId, refund.currency, refund.amount);
        return {
          ...refund,
          destination:
            refundCounts.get(key) === 1
              ? (destinationByKey.get(key) ?? null)
              : null,
        };
      }) ?? null,
    hasDestinations: rows.destinations !== undefined,
    skipped,
  };
}

export async function readAmazonExport(
  archive: Blob,
  signal: AbortSignal,
): Promise<AmazonExport> {
  if (archive.size > maxArchiveBytes) throw new AmazonExportError('too-large');
  const zip = new ZipReader(new BlobReader(archive));
  const rows: Partial<Record<CsvKind, ReturnType<typeof readCsv>>> = {};
  try {
    let count = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      if (++count > maxEntries) throw new AmazonExportError('too-large');
      if (entry.directory || !('getData' in entry)) continue;
      const kind = csvKinds.find(
        key => amazonExportFiles[key] === entry.filename,
      );
      if (!kind) continue;
      if (rows[kind] || entry.encrypted) throw new AmazonExportError(kind);
      if (
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        entry.uncompressedSize > maxCsvBytes
      ) {
        throw new AmazonExportError('too-large');
      }

      try {
        const bytes = new Uint8Array(entry.uncompressedSize);
        let offset = 0;
        await entry.getData(
          new WritableStream<Uint8Array>({
            write(chunk) {
              if (offset + chunk.length > bytes.length) {
                throw new AmazonExportError(kind);
              }
              bytes.set(chunk, offset);
              offset += chunk.length;
            },
          }),
          {
            checkCrc32: true,
            checkLocalFilename: true,
            useWebWorkers: false,
            signal,
          },
        );
        if (offset !== bytes.length) throw new AmazonExportError(kind);
        rows[kind] = readCsv(kind, bytes);
      } catch {
        signal.throwIfAborted();
        throw new AmazonExportError(kind);
      }
    }
    signal.throwIfAborted();
    if (!rows.orders) throw new AmazonExportError('missing-orders');
    return parseAmazonExport(rows);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AmazonExportError) throw error;
    throw new AmazonExportError('invalid-zip');
  } finally {
    await zip.close();
  }
}
