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
  refundIdentity?: { date: string; currency: string; amount: number };
};

type AmazonNoteBlock = Pick<AmazonNoteDetails, 'kind' | 'orderId'> & {
  start: number;
  end: number;
  text: string;
};

type AmazonNotesParseResult =
  | { status: 'none' | 'malformed' | 'ambiguous' }
  | { status: 'attached'; block: AmazonNoteBlock };

type AmazonNoteUpdate =
  | { status: 'append' | 'replace' | 'identical'; notes: string }
  | { status: 'malformed' | 'ambiguous' | 'invalid-details' };

type AmazonNotesIndex = {
  purchaseOwners: ReadonlyMap<string, ReadonlySet<string>>;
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

function scanAmazonNoteMarkers(notes: string) {
  const openers: { line: string; start: number }[] = [];
  const closers: { line: string; start: number }[] = [];
  const purchaseOrderIds = new Set<string>();

  for (const match of notes.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    const trimmed = line.trim();
    if (/^\[Amazon[ \t]+(?:Order|Refund)(?=$|[\]: \t])/i.test(trimmed)) {
      openers.push({ line, start: match.index });
      const orderId = trimmed.match(
        /^\[Amazon[ \t]+Order[ \t]*:[ \t]*([A-Za-z0-9][A-Za-z0-9_-]*)(?=$|[\] \t])/i,
      )?.[1];
      if (orderId) purchaseOrderIds.add(orderId);
    } else if (/^\[\/Amazon(?=$|[\] \t])/i.test(trimmed)) {
      closers.push({ line, start: match.index });
    }
  }
  return { openers, closers, purchaseOrderIds };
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
  return {
    status: 'attached',
    block: {
      kind: parsed[1] === 'Order' ? 'purchase' : 'refund',
      orderId: parsed[2],
      start: opener.start,
      end,
      text: text.slice(opener.start, end),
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
    details.originalItems.some(item => !item.trim())
  ) {
    return null;
  }
  return [
    '[Amazon Refund: ' + details.orderId + ']',
    'Refund amount: ' + details.refundAmount,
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
  const attachedTransactionIds = new Set<string>();
  const notesByTransaction = new Map<string, string>();
  for (const { id, notes } of rows) {
    if (!notes) continue;
    const { openers, closers, purchaseOrderIds } = scanAmazonNoteMarkers(notes);
    if (openers.length || closers.length) {
      attachedTransactionIds.add(id);
      notesByTransaction.set(id, notes);
    }
    for (const orderId of purchaseOrderIds) {
      const owners = purchaseOwners.get(orderId) ?? new Set<string>();
      owners.add(id);
      purchaseOwners.set(orderId, owners);
    }
  }
  return { purchaseOwners, attachedTransactionIds, notesByTransaction };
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
