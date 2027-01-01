import { getCurrency, getDecimalPlaces } from './currencies';

export const maxAmazonAttachmentBatchSize = 1000;

export type AmazonRefundIdentity = {
  date: string;
  currency: string;
  amount: number;
};

export type AmazonNoteDetails =
  | {
      kind: 'purchase';
      orderId: string;
      items: readonly { productName: string; lineTotal: string }[];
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
      if (/^\[Amazon[ \t]+(?:Order|Refund)[ \t]*:[ \t]*$/i.test(trimmed)) {
        const continuation = notes
          .slice(match.index + line.length)
          .match(
            /^(?:\r\n|\r|\n)[ \t]*(\d{3}-\d{7}-\d{7})[ \t]*(?:\]|[),;.:/]?[ \t]*(?=\r|\n|$))/,
          );
        if (continuation) {
          (openerKind === 'order' ? purchaseOrderIds : refundOrderIds).add(
            continuation[1],
          );
        }
      }
      const orderId = trimmed.match(
        /^\[Amazon[ \t]+Order[ \t]*:[ \t]*([A-Za-z0-9][A-Za-z0-9_-]*)(?=$|[^A-Za-z0-9_-])/i,
      )?.[1];
      if (orderId) purchaseOrderIds.add(orderId);
      const refundOrderId = trimmed.match(
        /^\[Amazon[ \t]+Refund[ \t]*:[ \t]*([A-Za-z0-9][A-Za-z0-9_-]*)(?=$|[^A-Za-z0-9_-])/i,
      )?.[1];
      if (refundOrderId) refundOrderIds.add(refundOrderId);
      for (const id of trimmed
        .split(']', 1)[0]
        .matchAll(
          /(?:^|[^A-Za-z0-9_-])(\d{3}-\d{7}-\d{7})(?=$|[^A-Za-z0-9_-])/g,
        )) {
        (openerKind === 'order' ? purchaseOrderIds : refundOrderIds).add(id[1]);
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

export function planAmazonNoteUpdate(
  notes: string | null | undefined,
  details: AmazonNoteDetails,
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
