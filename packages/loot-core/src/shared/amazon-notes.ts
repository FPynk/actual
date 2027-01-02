import { currencies, getCurrency, getDecimalPlaces } from './currencies';
import type { ObjectExpression } from './query';

export const maxAmazonAttachmentBatchSize = 1000;

export type AmazonReviewScope = {
  accountId: string | null;
  showReconciled: boolean;
} & (
  | { mode: 'checked'; checkedIds: readonly string[] }
  | { mode: 'register'; filters: readonly ObjectExpression[] }
);

export type AmazonRefundIdentity = {
  date: string;
  currency: string;
  amount: number;
};

export type AmazonNoteDetails =
  | {
      kind: 'purchase';
      source?: 'zip';
      orderId: string;
      items: readonly { productName: string; lineTotal: string }[];
    }
  | {
      kind: 'purchase';
      source: 'pdf';
      orderId: string;
      productText: readonly string[];
      amount: number;
      date: string;
      currency: string;
      mismatchApproval?: {
        transactionId: string;
        orderId: string;
        bankAmount: number;
        orderAmount: number;
        currency: string;
      };
    }
  | {
      kind: 'refund';
      orderId: string;
      refundAmount: string;
      originalItems: readonly string[];
      identity?: AmazonRefundIdentity;
    };

export type AmazonAttachmentSnapshot = {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  payeeName: string;
  notes: string | null;
};

export type AmazonAttachmentSelection = {
  snapshot: AmazonAttachmentSnapshot;
  details: AmazonNoteDetails;
  replace: boolean;
};

type AmazonNoteBlock = Pick<AmazonNoteDetails, 'kind' | 'orderId'> & {
  start: number;
  end: number;
  text: string;
  refundIdentity?: AmazonRefundIdentity;
};

type AmazonNotesParseResult =
  | { status: 'none' | 'malformed' | 'ambiguous' }
  | { status: 'attached'; block: AmazonNoteBlock };

type AmazonNoteUpdate =
  | { status: 'append' | 'replace' | 'identical'; notes: string }
  | { status: 'malformed' | 'ambiguous' | 'invalid-details' };

type AmazonNotesIndex = {
  purchaseOwners: ReadonlyMap<string, ReadonlySet<string>>;
  refundOwners: ReadonlyMap<string, ReadonlySet<string>>;
  unresolvedRefundOrderIds: ReadonlySet<string>;
  attachedTransactionIds: ReadonlySet<string>;
  notesByTransaction: ReadonlyMap<string, string>;
};

export type AmazonNoteSelection = Pick<
  AmazonNoteDetails,
  'kind' | 'orderId'
> & {
  transactionId: string;
};

const orderIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const openingMarker =
  /^\[Amazon (Order|Refund): ([A-Za-z0-9][A-Za-z0-9_-]*)\]$/;
const closingMarker = '[/Amazon]';

export function isValidAmazonRefundIdentity(
  identity: AmazonRefundIdentity,
): boolean {
  if (
    !identity ||
    !/^\d{4}-\d{2}-\d{2}$/.test(identity.date) ||
    !/^[A-Z]{3}$/.test(identity.currency) ||
    getCurrency(identity.currency).code !== identity.currency ||
    !Number.isSafeInteger(identity.amount) ||
    identity.amount <= 0
  ) {
    return false;
  }
  const parsed = Date.parse(`${identity.date}T00:00:00Z`);
  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === identity.date
  );
}

export function amazonRefundKey(
  orderId: string,
  identity: AmazonRefundIdentity,
): string {
  return JSON.stringify([
    orderId,
    identity.date,
    identity.currency,
    identity.amount,
  ]);
}

function refundAmountText(identity: AmazonRefundIdentity) {
  const places = getDecimalPlaces(identity.currency);
  const digits = String(identity.amount).padStart(places + 1, '0');
  return places
    ? `${digits.slice(0, -places)}.${digits.slice(-places)}`
    : digits;
}

function parseRefundIdentity(text: string): AmazonRefundIdentity | undefined {
  const lines = text.split(/\r\n?|\n/);
  if (
    lines.slice(3).some(line => /^Refund (?:date|amount):/i.test(line.trim()))
  ) {
    return undefined;
  }
  const date = /^Refund date: (\d{4}-\d{2}-\d{2})$/.exec(lines[1] ?? '')?.[1];
  const amountMatch = /^Refund amount: ([A-Z]{3}) (\d+)(?:\.(\d+))?$/.exec(
    lines[2] ?? '',
  );
  if (!date || !amountMatch) return undefined;
  const currency = amountMatch[1];
  const places = getDecimalPlaces(currency);
  if ((amountMatch[3]?.length ?? 0) !== places) return undefined;
  const identity = {
    date,
    currency,
    amount: Number(amountMatch[2] + (amountMatch[3] ?? '')),
  };
  return isValidAmazonRefundIdentity(identity) ? identity : undefined;
}

function scanAmazonNoteMarkers(notes: string) {
  const openers: { line: string; start: number }[] = [];
  const closers: { line: string; start: number }[] = [];
  const purchaseOrderIds = new Set<string>();
  const refundOrderIds = new Set<string>();

  for (const match of notes.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    const trimmed = line.trim();
    const openerKind = /^\[Amazon[ \t]+(Order|Refund)(?=$|[^A-Za-z0-9_-])/i
      .exec(trimmed)?.[1]
      ?.toLowerCase();
    if (openerKind) {
      openers.push({ line, start: match.index });
      const prefix =
        /^\[Amazon[ \t]+(?:Order|Refund)[ \t]*:?[ \t]*#?[ \t]*/i.exec(
          trimmed,
        )?.[0] ?? '';
      const sameLine = trimmed.slice(prefix.length);
      const continuation =
        notes
          .slice(match.index + line.length)
          .match(/^(?:\r\n|\r|\n)([^\r\n]*)/)?.[1] ?? '';
      const wrapped = !sameLine;
      const candidate = wrapped ? continuation.trimStart() : sameLine;
      const token = /^[A-Za-z0-9][A-Za-z0-9_-]*/.exec(candidate)?.[0];
      const canonical = token && /^\d{3}-\d{7}-\d{7}$/.test(token);
      const establishedCustomId =
        !wrapped &&
        /^\[Amazon[ \t]+(?:Order|Refund)[ \t]*:[ \t]*[A-Za-z0-9]/i.test(
          trimmed,
        );
      const competingWrappedId =
        wrapped &&
        token &&
        /^[ \t]+\d{3}-\d{7}-\d{7}(?=$|[^A-Za-z0-9_-])/.test(
          candidate.slice(token.length),
        );
      if (token && (canonical || establishedCustomId) && !competingWrappedId) {
        (openerKind === 'order' ? purchaseOrderIds : refundOrderIds).add(token);
      }
    } else if (/^\[\/Amazon(?=$|[\] \t])/i.test(trimmed)) {
      closers.push({ line, start: match.index });
    }
  }
  return { openers, closers, purchaseOrderIds, refundOrderIds };
}

export function parseAmazonNotes(
  notes: string | null | undefined,
): AmazonNotesParseResult {
  const text = notes ?? '';
  const { openers, closers } = scanAmazonNoteMarkers(text);
  if (openers.length > 1 || closers.length > 1) return { status: 'ambiguous' };
  const [opener] = openers;
  const [closer] = closers;
  if (!opener && !closer) return { status: 'none' };
  const parsed = opener?.line.match(openingMarker);
  if (
    !opener ||
    !closer ||
    !parsed?.[2] ||
    closer.line !== closingMarker ||
    closer.start <= opener.start
  ) {
    return { status: 'malformed' };
  }
  const end = closer.start + closingMarker.length;
  const blockText = text.slice(opener.start, end);
  return {
    status: 'attached',
    block: {
      kind: parsed[1] === 'Order' ? 'purchase' : 'refund',
      orderId: parsed[2],
      start: opener.start,
      end,
      text: blockText,
      ...(parsed[1] === 'Refund'
        ? { refundIdentity: parseRefundIdentity(blockText) }
        : {}),
    },
  };
}

function productNameInNote(productName: string) {
  // Keep multiline names, but prefix continuation lines so they cannot act as markers.
  return productName
    .replace(/#(?=[^#\s])/g, '##')
    .replace(/\r\n?|\n/g, '\n  > ');
}

function isSingleLineAmount(amount: string) {
  return amount.trim().length > 0 && !/[\r\n]/.test(amount);
}

export function formatAmazonNoteBlock(
  details: AmazonNoteDetails,
): string | null {
  if (!orderIdPattern.test(details.orderId) || /[\r\n]/.test(details.orderId)) {
    return null;
  }
  if (details.kind === 'purchase') {
    if (details.source === 'pdf') return formatAmazonPdfNoteBlock(details);
    if (
      !details.items.length ||
      details.items.some(
        item => !item.productName.trim() || !isSingleLineAmount(item.lineTotal),
      )
    ) {
      return null;
    }
    return [
      '[Amazon Order: ' + details.orderId + ']',
      ...details.items.map(
        item =>
          '- ' +
          productNameInNote(item.productName) +
          ' (' +
          item.lineTotal +
          ')',
      ),
      closingMarker,
    ].join('\n');
  }
  if (
    !isSingleLineAmount(details.refundAmount) ||
    (details.identity && !isValidAmazonRefundIdentity(details.identity)) ||
    details.originalItems.some(item => !item.trim())
  ) {
    return null;
  }
  return [
    '[Amazon Refund: ' + details.orderId + ']',
    ...(details.identity
      ? [
          'Refund date: ' + details.identity.date,
          'Refund amount: ' +
            details.identity.currency +
            ' ' +
            refundAmountText(details.identity),
        ]
      : ['Refund amount: ' + details.refundAmount]),
    ...(details.originalItems.length
      ? [
          'Original order items:',
          ...details.originalItems.map(item => '- ' + productNameInNote(item)),
        ]
      : []),
    closingMarker,
  ].join('\n');
}

export type AmazonPdfNotePreviewDetails = {
  orderId: string;
  productText: readonly string[];
};

export type AmazonPdfNotePreview =
  | { status: 'append' | 'replace' | 'identical'; notes: string; block: string }
  | {
      status: 'blocked';
      reason:
        | 'invalid-details'
        | 'malformed'
        | 'ambiguous'
        | 'different-order'
        | 'not-pdf-only';
    };

export function formatAmazonPdfNoteBlock(
  details: AmazonPdfNotePreviewDetails,
): string | null {
  if (
    !/^\d{3}-\d{7}-\d{7}$/.test(details.orderId) ||
    /[\r\n]/.test(details.orderId) ||
    details.productText.length === 0 ||
    details.productText.some(text => !text.trim())
  ) {
    return null;
  }
  return [
    `[Amazon Order: ${details.orderId}]`,
    'Source: Order history PDF',
    'Product text:',
    ...details.productText.map(text => '  > ' + productNameInNote(text)),
    closingMarker,
  ].join('\n');
}

const currencyAmountPatterns = new Map<string, RegExp>();

function hasCurrencyAmount(line: string, token: string) {
  if (!token) return false;
  let pattern = currencyAmountPatterns.get(token);
  if (!pattern) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${escaped}\\s*[+-]?\\d|\\d[\\d,.]*\\s*${escaped}(?:$|[^\\p{L}\\p{N}])`,
      'u',
    );
    currencyAmountPatterns.set(token, pattern);
  }
  return pattern.test(line);
}

function isUnambiguouslyPdfOnlyPurchase(block: AmazonNoteBlock): boolean {
  const lines = block.text.split(/\r\n?|\n/);
  const content = lines.slice(3, -1);
  return (
    block.kind === 'purchase' &&
    lines[1] === 'Source: Order history PDF' &&
    lines[2] === 'Product text:' &&
    content.length > 0 &&
    content.some(line => line.startsWith('  > ') && line.slice(4).trim()) &&
    content.every(
      line =>
        line.startsWith('  > ') &&
        !/\(\s*[+-]?\d[\d,]*(?:\.\d+)?\s*\)/.test(line) &&
        !/\b\d+[.,]\d{2,}\b(?![\s-]*(?:inches|inch|in|mm|cm|km|m|oz|kg|lbs|lb|feet|ft|yd)\b)/iu.test(
          line,
        ) &&
        !currencies.some(
          ({ code, symbol }) =>
            hasCurrencyAmount(line, code) || hasCurrencyAmount(line, symbol),
        ),
    )
  );
}

let purchasePriceFormatters:
  | { code: string; formatter: Intl.NumberFormat }[]
  | undefined;

function isGeneratedPricedPurchase(block: AmazonNoteBlock): boolean {
  if (block.kind !== 'purchase') return false;
  const lines = block.text.split(/\r\n?|\n/).slice(1, -1);
  if (!lines.length) return false;
  const items: string[] = [];
  for (const line of lines) {
    if (line.startsWith('- ') && line.slice(2).trim()) {
      items.push(line.slice(2));
    } else if (line.startsWith('  > ') && items.length) {
      items[items.length - 1] += `\n${line.slice(4)}`;
    } else {
      return false;
    }
  }
  return items.every(item => {
    const price = / \(([^()\r\n]+)\)$/.exec(item);
    const name = price ? item.slice(0, price.index).trim() : '';
    if (!name || !price) return false;
    const amountText = price[1].replace(/\s/g, '');
    const numericParts = amountText.match(/-?\d[\d,.]*/g);
    if (
      numericParts?.length !== 1 ||
      !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(numericParts[0])
    ) {
      return false;
    }
    const sign = amountText.startsWith('-') ? -1 : 1;
    const numeric =
      Number(numericParts[0].replaceAll(',', '')) *
      (numericParts[0].startsWith('-') ? 1 : sign);
    if (!Number.isFinite(numeric)) return false;
    purchasePriceFormatters ??= currencies
      .filter(({ code }) => Boolean(code))
      .flatMap(({ code }) => {
        const places = getDecimalPlaces(code);
        return [
          {
            code,
            formatter: new Intl.NumberFormat('en-US', {
              style: 'currency',
              currency: code,
            }),
          },
          {
            code,
            formatter: new Intl.NumberFormat('en-US', {
              style: 'currency',
              currency: code,
              minimumFractionDigits: places,
              maximumFractionDigits: places,
            }),
          },
        ];
      });
    return purchasePriceFormatters.some(({ code, formatter }) => {
      const parts = formatter.formatToParts(numeric);
      const formatted = parts
        .map(part => part.value)
        .join('')
        .replace(/\s/g, '');
      const withCode = parts
        .map(part => (part.type === 'currency' ? code : part.value))
        .join('')
        .replace(/\s/g, '');
      return amountText === formatted || amountText === withCode;
    });
  });
}

export function isValidAmazonZipPurchase(
  details: Extract<AmazonNoteDetails, { kind: 'purchase'; source?: 'zip' }>,
): boolean {
  if (details.items.some(item => /[()]/.test(item.lineTotal))) return false;
  const formatted = formatAmazonNoteBlock(details);
  if (!formatted) return false;
  const parsed = parseAmazonNotes(formatted);
  return (
    parsed.status === 'attached' && isGeneratedPricedPurchase(parsed.block)
  );
}

export function canReplaceAmazonPurchaseWithZip(
  notes: string | null | undefined,
  orderId: string,
): boolean {
  if (!orderIdPattern.test(orderId)) return false;
  const parsed = parseAmazonNotes(notes);
  return (
    parsed.status === 'attached' &&
    parsed.block.orderId === orderId &&
    (isUnambiguouslyPdfOnlyPurchase(parsed.block) ||
      isGeneratedPricedPurchase(parsed.block))
  );
}

export function planAmazonPdfNotePreview(
  notes: string | null | undefined,
  details: AmazonPdfNotePreviewDetails,
): AmazonPdfNotePreview {
  const currentNotes = notes ?? '';
  const parsed = parseAmazonNotes(currentNotes);
  if (parsed.status === 'malformed' || parsed.status === 'ambiguous') {
    return { status: 'blocked', reason: parsed.status };
  }
  const block = formatAmazonPdfNoteBlock(details);
  if (block === null) return { status: 'blocked', reason: 'invalid-details' };

  if (parsed.status === 'attached') {
    if (
      parsed.block.kind !== 'purchase' ||
      parsed.block.orderId !== details.orderId
    ) {
      return { status: 'blocked', reason: 'different-order' };
    }
    if (parsed.block.text.replace(/\r\n?|\n/g, '\n') === block) {
      return {
        status: 'identical',
        notes: currentNotes,
        block: parsed.block.text,
      };
    }
    if (!isUnambiguouslyPdfOnlyPurchase(parsed.block)) {
      return { status: 'blocked', reason: 'not-pdf-only' };
    }
    const lineBreak = parsed.block.text.match(/\r\n?|\n/)?.[0] ?? '\n';
    return {
      status: 'replace',
      notes:
        currentNotes.slice(0, parsed.block.start) +
        block.replaceAll('\n', lineBreak) +
        currentNotes.slice(parsed.block.end),
      block: block.replaceAll('\n', lineBreak),
    };
  }

  const trailingLineBreaks =
    currentNotes.slice(-4).match(/(?:\r\n|\r|\n){1,2}$/)?.[0] ?? '';
  const lineBreak =
    trailingLineBreaks.match(/\r\n?|\n/)?.[0] ??
    currentNotes.match(/\r\n?|\n/)?.[0] ??
    '\n';
  const separator = currentNotes
    ? lineBreak.repeat(
        Math.max(0, 2 - (trailingLineBreaks.match(/\r\n?|\n/g)?.length ?? 0)),
      )
    : '';
  const formattedBlock = block.replaceAll('\n', lineBreak);
  return {
    status: 'append',
    notes: currentNotes + separator + formattedBlock,
    block: formattedBlock,
  };
}

export function planAmazonNoteUpdate(
  notes: string | null | undefined,
  details: Exclude<AmazonNoteDetails, { kind: 'purchase'; source: 'pdf' }>,
): AmazonNoteUpdate {
  const currentNotes = notes ?? '';
  const parsed = parseAmazonNotes(currentNotes);
  if (parsed.status === 'malformed' || parsed.status === 'ambiguous') {
    return { status: parsed.status };
  }
  const newBlock = formatAmazonNoteBlock(details);
  if (newBlock === null) return { status: 'invalid-details' };

  if (parsed.status === 'attached') {
    const { block } = parsed;
    const lineBreak = block.text.match(/\r\n?|\n/)?.[0] ?? '\n';
    if (block.text.replace(/\r\n?|\n/g, '\n') === newBlock) {
      return { status: 'identical', notes: currentNotes };
    }
    return {
      status: 'replace',
      notes:
        currentNotes.slice(0, block.start) +
        newBlock.replaceAll('\n', lineBreak) +
        currentNotes.slice(block.end),
    };
  }

  const trailingLineBreaks =
    currentNotes.slice(-4).match(/(?:\r\n|\r|\n){1,2}$/)?.[0] ?? '';
  const lineBreak =
    trailingLineBreaks.match(/\r\n?|\n/)?.[0] ??
    currentNotes.match(/\r\n?|\n/)?.[0] ??
    '\n';
  const separator = currentNotes
    ? lineBreak.repeat(
        Math.max(0, 2 - (trailingLineBreaks.match(/\r\n?|\n/g)?.length ?? 0)),
      )
    : '';
  return {
    status: 'append',
    notes: currentNotes + separator + newBlock.replaceAll('\n', lineBreak),
  };
}

export function buildAmazonNotesIndex(
  rows: readonly { id: string; notes?: string | null }[],
): AmazonNotesIndex {
  const purchaseOwners = new Map<string, Set<string>>();
  const refundOwners = new Map<string, Set<string>>();
  const unresolvedRefundOrderIds = new Set<string>();
  const attachedTransactionIds = new Set<string>();
  const notesByTransaction = new Map<string, string>();
  for (const { id, notes } of rows) {
    if (!notes) continue;
    const { openers, closers, purchaseOrderIds, refundOrderIds } =
      scanAmazonNoteMarkers(notes);
    if (openers.length || closers.length) {
      attachedTransactionIds.add(id);
      notesByTransaction.set(id, notes);
    }
    for (const orderId of purchaseOrderIds) {
      const owners = purchaseOwners.get(orderId) ?? new Set<string>();
      owners.add(id);
      purchaseOwners.set(orderId, owners);
    }
    const parsed = parseAmazonNotes(notes);
    for (const orderId of refundOrderIds) {
      if (
        parsed.status !== 'attached' ||
        parsed.block.kind !== 'refund' ||
        !parsed.block.refundIdentity ||
        parsed.block.orderId !== orderId
      ) {
        unresolvedRefundOrderIds.add(orderId);
        continue;
      }
      const key = amazonRefundKey(orderId, parsed.block.refundIdentity);
      const owners = refundOwners.get(key) ?? new Set<string>();
      owners.add(id);
      refundOwners.set(key, owners);
    }
  }
  return {
    purchaseOwners,
    refundOwners,
    unresolvedRefundOrderIds,
    attachedTransactionIds,
    notesByTransaction,
  };
}

export function findAmazonRefundConflicts(
  index: AmazonNotesIndex,
  selections: readonly {
    transactionId: string;
    orderId: string;
    identity: AmazonRefundIdentity;
  }[],
): ReadonlySet<string> {
  const conflicts = new Set<string>();
  const selectedOwners = new Map<string, string>();
  for (const { transactionId, orderId, identity } of selections) {
    if (
      !isValidAmazonRefundIdentity(identity) ||
      index.unresolvedRefundOrderIds.has(orderId)
    ) {
      conflicts.add(transactionId);
      continue;
    }
    const key = amazonRefundKey(orderId, identity);
    const owners = index.refundOwners.get(key);
    if (owners && (owners.size !== 1 || !owners.has(transactionId))) {
      conflicts.add(transactionId);
    }
    const previous = selectedOwners.get(key);
    if (previous !== undefined) {
      conflicts.add(previous);
      conflicts.add(transactionId);
    } else {
      selectedOwners.set(key, transactionId);
    }
  }
  return conflicts;
}

export function findAmazonPurchaseConflicts(
  index: AmazonNotesIndex,
  selections: readonly AmazonNoteSelection[],
): ReadonlySet<string> {
  const conflicts = new Set<string>();
  const firstSelectedOwner = new Map<string, string>();
  for (const { kind, orderId, transactionId } of selections) {
    if (kind !== 'purchase') continue;
    const existingOwners = index.purchaseOwners.get(orderId);
    if (
      existingOwners &&
      (existingOwners.size !== 1 || !existingOwners.has(transactionId))
    ) {
      conflicts.add(transactionId);
    }
    const previousSelection = firstSelectedOwner.get(orderId);
    if (previousSelection !== undefined) {
      conflicts.add(previousSelection);
      conflicts.add(transactionId);
    } else {
      firstSelectedOwner.set(orderId, transactionId);
    }
  }
  return conflicts;
}
