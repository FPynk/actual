// @ts-strict-ignore
import { Timestamp } from '@actual-app/crdt';

import * as connection from '#platform/server/connection';
import {
  buildAmazonNotesIndex,
  findAmazonPurchaseConflicts,
  findAmazonRefundConflicts,
  parseAmazonNotes,
} from '#shared/amazon-notes';
import type {
  AmazonAttachmentSelection,
  AmazonRefundIdentity,
} from '#shared/amazon-notes';
import { getIn } from '#shared/util';
import type { HandlerFunctions } from '#types/handlers';

import { getMutatorContext, withMutatorContext } from './mutators';
import { sendMessages } from './sync';
import type { Message } from './sync';

// A marker always sits as the first entry to simplify logic
type AmazonSnapshot = Omit<AmazonAttachmentSelection['snapshot'], 'notes'>;
type MarkerMessage = {
  type: 'marker';
  meta?: unknown;
  amazonSnapshots?: AmazonSnapshot[];
};
type MessagesMessage = {
  type: 'messages';
  messages: Message[];
  meta?: unknown;
  oldData;
  undoTag;
};
let MESSAGE_HISTORY: Array<MarkerMessage | MessagesMessage> = [
  { type: 'marker' },
];
let CURSOR = 0;
const HISTORY_SIZE = 20;

export type UndoState = {
  messages: Message[];
  meta?: unknown;
  tables: string[];
  undoTag: string;
};

function trimHistory() {
  MESSAGE_HISTORY = MESSAGE_HISTORY.slice(0, CURSOR + 1);

  const markers = MESSAGE_HISTORY.filter(item => item.type === 'marker');
  if (markers.length > HISTORY_SIZE) {
    const slice = markers.slice(-HISTORY_SIZE);
    const cutoff = MESSAGE_HISTORY.indexOf(slice[0]);
    MESSAGE_HISTORY = MESSAGE_HISTORY.slice(cutoff);
    CURSOR = MESSAGE_HISTORY.length - 1;
  }
}

export function appendMessages(messages, oldData) {
  const context = getMutatorContext();

  if (context.undoListening && messages.length > 0) {
    trimHistory();

    const { undoTag } = context;

    MESSAGE_HISTORY.push({
      type: 'messages',
      messages,
      oldData,
      undoTag,
    });
    CURSOR++;
  }
}

export function clearUndo() {
  MESSAGE_HISTORY = [{ type: 'marker' }];
  CURSOR = 0;
}

export function withUndo<T>(
  func: () => Promise<T>,
  meta?: unknown,
  amazonSnapshots?: AmazonSnapshot[],
): Promise<T> {
  const context = getMutatorContext();
  if (context.undoDisabled || context.undoListening) {
    return func();
  }

  const previousHistory = MESSAGE_HISTORY;
  const previousCursor = CURSOR;
  MESSAGE_HISTORY = MESSAGE_HISTORY.slice(0, CURSOR + 1);

  const marker: MarkerMessage = { type: 'marker', meta, amazonSnapshots };

  if (MESSAGE_HISTORY[MESSAGE_HISTORY.length - 1].type === 'marker') {
    MESSAGE_HISTORY[MESSAGE_HISTORY.length - 1] = marker;
  } else {
    MESSAGE_HISTORY.push(marker);
    CURSOR++;
  }

  const markerCursor = CURSOR;
  return withMutatorContext(
    { undoListening: true, undoTag: context.undoTag },
    func,
  ).catch(error => {
    if (
      amazonSnapshots &&
      CURSOR === markerCursor &&
      MESSAGE_HISTORY[markerCursor] === marker
    ) {
      MESSAGE_HISTORY = previousHistory;
      CURSOR = previousCursor;
    }
    throw error;
  });
}

export function undoable<T extends HandlerFunctions>(
  func: T,
  metaFunc?: (...metaArgs: Parameters<T>) => unknown,
) {
  return (...args: Parameters<T>) => {
    return withUndo<Awaited<ReturnType<T>>>(
      () => {
        return func.apply(null, args);
      },
      metaFunc ? metaFunc(...args) : undefined,
    );
  };
}

async function applyUndoAction(messages, meta, undoTag) {
  await withMutatorContext({ undoListening: false }, () => {
    return sendMessages(
      messages.map(msg => ({ ...msg, timestamp: Timestamp.send() })),
    );
  });

  const tables = messages.reduce((acc, message) => {
    if (!acc.includes(message.dataset)) {
      acc.push(message.dataset);
    }
    return acc;
  }, []);

  connection.send('undo-event', {
    messages,
    tables,
    meta,
    undoTag,
  });
}

export async function undo() {
  const end = CURSOR;
  let nextCursor = Math.max(CURSOR - 1, 0);

  // Walk back to the nearest marker
  while (nextCursor > 0 && MESSAGE_HISTORY[nextCursor].type !== 'marker') {
    nextCursor--;
  }

  const meta = MESSAGE_HISTORY[nextCursor].meta;
  const start = Math.max(nextCursor, 0);
  const entries = MESSAGE_HISTORY.slice(start, end + 1).filter(
    (entry): entry is MessagesMessage => entry.type === 'messages',
  );

  if (entries.length > 0) {
    if (isAmazonBatch(meta) && !(await amazonNotesMatch(entries, false))) {
      discardAmazonHistory(nextCursor, 'undo');
      return;
    }
    CURSOR = nextCursor;
    const toApply = entries
      .reduce((acc, entry) => {
        return acc.concat(
          entry.messages
            .map(message => undoMessage(message, entry.oldData))
            .filter(x => x),
        );
      }, [])
      .reverse();

    try {
      await applyUndoAction(toApply, meta, entries[0].undoTag);
    } catch (error) {
      if (isAmazonBatch(meta)) {
        let retrySafe = false;
        try {
          retrySafe = await amazonNotesMatch(entries, false);
        } catch {
          /* Keep the advanced cursor if the result is uncertain. */
        }
        if (retrySafe) CURSOR = end;
        connection.send('amazon-history-write-failed', {
          direction: 'undo',
          retrySafe,
        });
      }
      throw error;
    }
  } else {
    CURSOR = nextCursor;
  }
}

function isAmazonBatch(meta: unknown) {
  return Boolean(meta && typeof meta === 'object' && 'amazonBatchId' in meta);
}

function discardAmazonHistory(start: number, direction: 'undo' | 'redo') {
  let end = start + 1;
  while (
    end < MESSAGE_HISTORY.length &&
    MESSAGE_HISTORY[end].type !== 'marker'
  ) {
    end++;
  }
  MESSAGE_HISTORY.splice(start, end - start);
  if (MESSAGE_HISTORY.length === 0) MESSAGE_HISTORY = [{ type: 'marker' }];
  CURSOR = Math.min(start, MESSAGE_HISTORY.length - 1);
  connection.send('amazon-history-skipped', { direction });
}

async function amazonNotesMatch(
  entries: MessagesMessage[],
  beforeApply: boolean,
  snapshots?: AmazonSnapshot[],
) {
  const db = await import('#server/db');
  const purchases: Array<{
    transactionId: string;
    kind: 'purchase';
    orderId: string;
  }> = [];
  const refunds: Array<{
    transactionId: string;
    orderId: string;
    identity: AmazonRefundIdentity;
  }> = [];
  for (const entry of entries) {
    for (const message of entry.messages) {
      if (message.dataset !== 'transactions' || message.column !== 'notes') {
        return false;
      }
      const current = await db.getTransaction(message.row);
      const expected = beforeApply
        ? undoMessage(message, entry.oldData)?.value
        : message.value;
      if (
        !current ||
        current.tombstone ||
        (current.notes ?? null) !== (expected ?? null)
      ) {
        return false;
      }
      if (beforeApply) {
        const snapshot = snapshots?.find(item => item.id === message.row);
        if (
          !snapshot ||
          current.account !== snapshot.account ||
          current.date !== snapshot.date ||
          current.amount !== snapshot.amount ||
          (current.payee ?? null) !== snapshot.payee ||
          current.transfer_id ||
          current.is_child ||
          current.starting_balance_flag
        ) {
          return false;
        }
        const payee = current.payee
          ? await db.getPayee(current.payee)
          : undefined;
        if ((payee?.name ?? '') !== snapshot.payeeName) return false;
        if (typeof message.value !== 'string') return false;
        const parsed = parseAmazonNotes(message.value);
        if (parsed.status !== 'attached') return false;
        if (parsed.block.kind === 'purchase') {
          purchases.push({
            transactionId: message.row,
            kind: 'purchase',
            orderId: parsed.block.orderId,
          });
        } else {
          const identity = parsed.block.refundIdentity;
          if (!identity || identity.amount !== snapshot.amount) return false;
          refunds.push({
            transactionId: message.row,
            orderId: parsed.block.orderId,
            identity,
          });
        }
      }
    }
  }
  if (beforeApply && (purchases.length || refunds.length)) {
    const existing = await db.all<{ id: string; notes: string | null }>(
      'SELECT id, notes FROM v_transactions WHERE tombstone = 0',
    );
    const index = buildAmazonNotesIndex(existing);
    if (
      findAmazonPurchaseConflicts(index, purchases).size ||
      findAmazonRefundConflicts(index, refunds).size
    ) {
      return false;
    }
  }
  return true;
}

export async function undoAmazonAttachmentBatch(token: string) {
  if (typeof token !== 'string' || !token) return false;
  let start = CURSOR;
  while (start > 0 && MESSAGE_HISTORY[start].type !== 'marker') start--;
  const marker = MESSAGE_HISTORY[start];
  if (
    start === CURSOR ||
    marker.type !== 'marker' ||
    !marker.meta ||
    typeof marker.meta !== 'object' ||
    !('amazonBatchId' in marker.meta) ||
    marker.meta.amazonBatchId !== token
  ) {
    return false;
  }
  const entries = MESSAGE_HISTORY.slice(start + 1, CURSOR + 1);
  const db = await import('#server/db');
  for (const entry of entries) {
    if (entry.type !== 'messages') return false;
    for (const message of entry.messages) {
      if (message.dataset !== 'transactions' || message.column !== 'notes') {
        return false;
      }
      const current = await db.getTransaction(message.row);
      if (
        !current ||
        current.tombstone ||
        (current.notes ?? null) !== (message.value ?? null)
      ) {
        return false;
      }
    }
  }
  await undo();
  return true;
}

function undoMessage(message, oldData) {
  const oldItem = getIn(oldData, [message.dataset, message.row]);
  if (oldItem) {
    let column = message.column;
    if (message.dataset === 'spreadsheet_cells') {
      // The spreadsheet messages use the `expr` column, but only as a
      // placeholder. We actually want to read the `cachedValue` prop
      // from the old item.
      column = 'cachedValue';
    }

    return { ...message, value: oldItem[column] };
  } else {
    if (message.dataset === 'spreadsheet_cells') {
      if (message.column === 'expr') {
        return { ...message, value: null };
      }
      return message;
    } else if (
      // The mapping fields aren't ever deleted... this should be
      // harmless since all they are is meta information. Maybe we
      // should fix this though.
      message.dataset !== 'category_mapping' &&
      message.dataset !== 'payee_mapping'
    ) {
      if (
        message.dataset === 'zero_budget_months' ||
        message.dataset === 'zero_budgets' ||
        message.dataset === 'reflect_budgets'
      ) {
        // Only these fields are reversable
        if (['buffered', 'amount', 'carryover'].includes(message.column)) {
          return { ...message, value: 0 };
        }
        if (['goal', 'long_goal'].includes(message.column)) {
          return { ...message, value: null };
        }
        return null;
      } else if (message.dataset === 'notes') {
        return { ...message, value: null };
      }

      return { ...message, column: 'tombstone', value: 1 };
    }
  }
  return null;
}

export async function redo() {
  const marker = MESSAGE_HISTORY[CURSOR];
  const meta = marker.type === 'marker' ? marker.meta : null;

  const start = CURSOR;
  let nextCursor = Math.min(CURSOR + 1, MESSAGE_HISTORY.length - 1);

  // Walk forward to the nearest marker
  while (
    nextCursor < MESSAGE_HISTORY.length - 1 &&
    MESSAGE_HISTORY[nextCursor].type !== 'marker'
  ) {
    nextCursor++;
  }

  const end = nextCursor;
  const entries = MESSAGE_HISTORY.slice(start + 1, end + 1).filter(
    (entry): entry is MessagesMessage => entry.type === 'messages',
  );

  if (entries.length > 0) {
    if (
      isAmazonBatch(meta) &&
      !(await amazonNotesMatch(
        entries,
        true,
        marker.type === 'marker' ? marker.amazonSnapshots : undefined,
      ))
    ) {
      discardAmazonHistory(start, 'redo');
      return;
    }
    CURSOR = nextCursor;
    const toApply = entries.reduce((acc, entry) => {
      return acc
        .concat(entry.messages)
        .concat(redoResurrections(entry.messages, entry.oldData));
    }, []);

    try {
      await applyUndoAction(toApply, meta, entries[entries.length - 1].undoTag);
    } catch (error) {
      if (isAmazonBatch(meta)) {
        let retrySafe = false;
        try {
          retrySafe = await amazonNotesMatch(
            entries,
            true,
            marker.type === 'marker' ? marker.amazonSnapshots : undefined,
          );
        } catch {
          /* Keep the advanced cursor if the result is uncertain. */
        }
        if (retrySafe) CURSOR = start;
        connection.send('amazon-history-write-failed', {
          direction: 'redo',
          retrySafe,
        });
      }
      throw error;
    }
  } else {
    CURSOR = nextCursor;
  }
}

function redoResurrections(messages, oldData): Message[] {
  const resurrect = new Set<string>();

  messages.forEach(message => {
    // If any of the ids didn't exist before, we need to "resurrect"
    // them by resetting their tombstones to 0
    const oldItem = getIn(oldData, [message.dataset, message.row]);
    if (
      !oldItem &&
      ![
        'zero_budget_months',
        'zero_budgets',
        'reflect_budgets',
        'notes',
        'category_mapping',
        'payee_mapping',
      ].includes(message.dataset)
    ) {
      resurrect.add(message.dataset + '.' + message.row);
    }
  });

  return [...resurrect].map(desc => {
    const [table, row] = desc.split('.');
    return {
      dataset: table,
      row,
      column: 'tombstone',
      value: 0,
      timestamp: Timestamp.send(),
    };
  });
}
