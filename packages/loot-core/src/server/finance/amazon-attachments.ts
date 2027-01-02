import * as db from '#server/db';
import { batchMessages } from '#server/sync';
import { withUndo } from '#server/undo';
import {
  amazonRefundKey,
  buildAmazonNotesIndex,
  canReplaceAmazonPurchaseWithZip,
  findAmazonPurchaseConflicts,
  findAmazonRefundConflicts,
  isValidAmazonRefundIdentity,
  isValidAmazonZipPurchase,
  maxAmazonAttachmentBatchSize,
  parseAmazonNotes,
  planAmazonNoteUpdate,
  planAmazonPdfNotePreview,
} from '#shared/amazon-notes';
import type {
  AmazonAttachmentSelection,
  AmazonReviewScope,
} from '#shared/amazon-notes';
import { currencies, getCurrency } from '#shared/currencies';

import { amazonScopeContainsSelections } from './amazon-scope';

export async function applyAmazonAttachments({
  selections,
  token,
  scope,
}: {
  selections: AmazonAttachmentSelection[];
  token: string;
  scope: AmazonReviewScope;
}) {
  if (
    typeof token !== 'string' ||
    token.length < 16 ||
    token.length > 100 ||
    !Array.isArray(selections) ||
    !selections.length ||
    selections.length > maxAmazonAttachmentBatchSize
  ) {
    return { status: 'invalid' as const };
  }
  const ids = new Set<string>();
  const refunds: Array<{
    transactionId: string;
    orderId: string;
    identity: NonNullable<
      Extract<
        AmazonAttachmentSelection['details'],
        { kind: 'refund' }
      >['identity']
    >;
  }> = [];
  for (const selection of selections) {
    const { snapshot, details, replace } = selection ?? {};
    if (
      !snapshot ||
      typeof snapshot.id !== 'string' ||
      ids.has(snapshot.id) ||
      typeof snapshot.account !== 'string' ||
      typeof snapshot.date !== 'string' ||
      !Number.isSafeInteger(snapshot.amount) ||
      !(typeof snapshot.payee === 'string' || snapshot.payee === null) ||
      typeof snapshot.payeeName !== 'string' ||
      !(typeof snapshot.notes === 'string' || snapshot.notes === null) ||
      typeof replace !== 'boolean' ||
      !details ||
      typeof details.orderId !== 'string'
    ) {
      return { status: 'invalid' as const };
    }
    if (details.kind === 'purchase') {
      if (snapshot.amount >= 0) return { status: 'invalid' as const };
      if (details.source === 'pdf') {
        if (typeof details.date !== 'string') {
          return { status: 'invalid' as const };
        }
        const parsedDate = Date.parse(`${details.date}T00:00:00Z`);
        const approval = details.mismatchApproval;
        if (
          !/^\d{3}-\d{7}-\d{7}$/.test(details.orderId) ||
          !Number.isSafeInteger(details.amount) ||
          details.amount <= 0 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(details.date) ||
          !Number.isFinite(parsedDate) ||
          new Date(parsedDate).toISOString().slice(0, 10) !== details.date ||
          !details.currency ||
          !currencies.some(currency => currency.code === details.currency) ||
          !Array.isArray(details.productText) ||
          !details.productText.length ||
          details.productText.length > 1000 ||
          Array.from(details.productText).some(
            text => typeof text !== 'string' || !text.trim(),
          ) ||
          (Math.abs(snapshot.amount) !== details.amount &&
            (!approval ||
              approval.transactionId !== snapshot.id ||
              approval.orderId !== details.orderId ||
              approval.bankAmount !== Math.abs(snapshot.amount) ||
              approval.orderAmount !== details.amount ||
              approval.currency !== details.currency))
        ) {
          return { status: 'invalid' as const };
        }
      } else if (
        (details.source !== undefined && details.source !== 'zip') ||
        !Array.isArray(details.items) ||
        !details.items.length ||
        details.items.length > 1000 ||
        Array.from(details.items).some(
          item =>
            !item ||
            typeof item.productName !== 'string' ||
            typeof item.lineTotal !== 'string',
        ) ||
        !isValidAmazonZipPurchase(details)
      ) {
        return { status: 'invalid' as const };
      }
    } else if (details.kind === 'refund') {
      if (
        snapshot.amount <= 0 ||
        typeof details.refundAmount !== 'string' ||
        !Array.isArray(details.originalItems) ||
        details.originalItems.length > 1000 ||
        Array.from(details.originalItems).some(item => typeof item !== 'string')
      ) {
        return { status: 'invalid' as const };
      }
      const identity = details.identity;
      if (
        !identity ||
        !isValidAmazonRefundIdentity(identity) ||
        identity.amount !== snapshot.amount
      ) {
        return { status: 'invalid' as const };
      }
      refunds.push({
        transactionId: snapshot.id,
        orderId: details.orderId,
        identity,
      });
    } else {
      return { status: 'invalid' as const };
    }
    ids.add(snapshot.id);
  }
  const pdfPurchases = selections.flatMap(({ details }) =>
    details.kind === 'purchase' && details.source === 'pdf' ? [details] : [],
  );
  if (pdfPurchases.length && pdfPurchases.length !== selections.length) {
    return { status: 'invalid' as const };
  }
  const scopeStatus = await amazonScopeContainsSelections(
    scope,
    selections.map(({ snapshot }) => snapshot.id),
  );
  if (scopeStatus === 'unsupported') {
    return { status: 'unsupported-scope' as const };
  }
  if (scopeStatus !== 'valid') return { status: 'stale' as const };
  if (pdfPurchases.length) {
    const preference = await db.first<Pick<db.DbPreference, 'value'>>(
      'SELECT value FROM preferences WHERE id = ?',
      ['defaultCurrencyCode'],
    );
    const code = preference?.value || '';
    if (
      pdfPurchases.some(
        details =>
          details.currency !== pdfPurchases[0].currency ||
          (code
            ? details.currency !== code
            : getCurrency(details.currency).decimalPlaces !==
              getCurrency('').decimalPlaces),
      )
    ) {
      return { status: 'stale' as const };
    }
  }
  const existing = await db.all<{ id: string; notes: string | null }>(
    'SELECT id, notes FROM v_transactions WHERE tombstone = 0',
  );
  const index = buildAmazonNotesIndex(existing);
  const conflicts = findAmazonPurchaseConflicts(
    index,
    selections.map(({ snapshot, details }) => ({
      transactionId: snapshot.id,
      kind: details.kind,
      orderId: details.orderId,
    })),
  );
  if (conflicts.size || findAmazonRefundConflicts(index, refunds).size) {
    return { status: 'conflict' as const };
  }
  const updates: { id: string; notes: string }[] = [];
  for (const { snapshot, details, replace } of selections) {
    const current = await db.getTransaction(snapshot.id);
    if (
      !current ||
      current.tombstone ||
      current.account !== snapshot.account ||
      current.date !== snapshot.date ||
      current.amount !== snapshot.amount ||
      (current.payee ?? null) !== snapshot.payee ||
      (current.notes ?? null) !== snapshot.notes ||
      current.transfer_id ||
      current.is_child ||
      current.starting_balance_flag
    ) {
      return { status: 'stale' as const };
    }
    const payee = current.payee ? await db.getPayee(current.payee) : undefined;
    if ((payee?.name ?? '') !== snapshot.payeeName) {
      return { status: 'stale' as const };
    }
    if (
      details.kind === 'purchase' &&
      details.source === 'pdf' &&
      !/^(?:amazon|amzn)(?:\.com|\s+(?:mktpl(?:ace)?|prime))?(?:\s*\*\s*[a-z0-9]+)?$/i.test(
        snapshot.payeeName.trim(),
      )
    ) {
      return { status: 'stale' as const };
    }
    const existingBlock = parseAmazonNotes(current.notes);
    if (
      replace &&
      (existingBlock.status !== 'attached' ||
        existingBlock.block.kind !== details.kind ||
        existingBlock.block.orderId !== details.orderId ||
        (details.kind === 'refund' &&
          (!existingBlock.block.refundIdentity ||
            !details.identity ||
            amazonRefundKey(
              details.orderId,
              existingBlock.block.refundIdentity,
            ) !== amazonRefundKey(details.orderId, details.identity))))
    ) {
      return { status: 'conflict' as const };
    }
    if (
      replace &&
      details.kind === 'purchase' &&
      details.source !== 'pdf' &&
      !canReplaceAmazonPurchaseWithZip(current.notes, details.orderId)
    ) {
      return { status: 'conflict' as const };
    }
    const planned =
      details.kind === 'purchase' && details.source === 'pdf'
        ? planAmazonPdfNotePreview(current.notes, details)
        : planAmazonNoteUpdate(current.notes, details);
    if (
      !('notes' in planned) ||
      (replace && planned.status !== 'replace') ||
      (!replace && planned.status !== 'append')
    ) {
      return { status: 'conflict' as const };
    }
    updates.push({ id: snapshot.id, notes: planned.notes });
  }
  await withUndo(
    () =>
      batchMessages(async () => {
        for (const update of updates) await db.updateTransaction(update);
      }),
    { amazonBatchId: token },
    selections.map(({ snapshot }) => ({
      id: snapshot.id,
      account: snapshot.account,
      date: snapshot.date,
      amount: snapshot.amount,
      payee: snapshot.payee,
      payeeName: snapshot.payeeName,
    })),
  );
  return { status: 'applied' as const, count: updates.length };
}
