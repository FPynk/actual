import { q, Query } from '@actual-app/core/shared/query';

import { aqlQuery } from '#queries/aqlQuery';

import {
  countUnmatchedAvailableAmazonOrders,
  matchAmazonTransactions,
} from './amazon-matcher';
import type { AmazonMatchingData } from './amazon-matcher';
import { buildAmazonNotesIndex } from './amazon-notes';

type RegisterRow = {
  id: string;
  date: string;
  amount: number;
  payeeName: string | null;
  accountName: string | null;
  account: string;
  payee: string | null;
  notes: string | null;
  starting_balance_flag?: boolean;
  transfer_id?: string | null;
  is_child?: boolean;
};

const fields = [
  'id',
  'date',
  'amount',
  'account',
  'payee',
  'notes',
  'starting_balance_flag',
  'transfer_id',
  'is_child',
  { payeeName: { $id: '$payee.name' } },
  { accountName: { $id: '$account.name' } },
];

export function getAmazonRegisterScope(query: Query, showReconciled: boolean) {
  const fullScope = new Query({
    ...query.serialize(),
    offset: null,
    limit: null,
  });
  return showReconciled
    ? fullScope
    : fullScope.filter({ reconciled: { $eq: false } });
}

export async function findAmazonRegisterMatches({
  scope,
  selectedIds,
  data,
  currency,
  signal,
}: {
  scope: Query;
  selectedIds: readonly string[];
  data: AmazonMatchingData;
  currency: string;
  signal: AbortSignal;
}) {
  const register = scope.select(fields);
  let rows: RegisterRow[] = [];
  if (selectedIds.length === 0) {
    const response = await aqlQuery(register);
    rows = response.data;
  } else {
    for (let offset = 0; offset < selectedIds.length; offset += 400) {
      signal.throwIfAborted();
      const response = await aqlQuery(
        register.options({ splits: 'none' }).filter({
          id: { $oneof: selectedIds.slice(offset, offset + 400) },
        }),
      );
      rows.push(...response.data);
    }
  }
  signal.throwIfAborted();

  const { data: existingNotes } = await aqlQuery(
    q('transactions')
      .options({ splits: 'all' })
      .filter({
        $or: [
          { notes: { $like: '%[Amazon%' } },
          { notes: { $like: '%[/Amazon%' } },
        ],
      })
      .select(['id', 'notes']),
  );
  signal.throwIfAborted();

  const notesIndex = buildAmazonNotesIndex(existingNotes);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const matchedRows = matchAmazonTransactions(
    rows
      .filter(
        row => !row.starting_balance_flag && !row.transfer_id && !row.is_child,
      )
      .map(row => ({
        id: row.id,
        date: row.date,
        payee: row.payeeName ?? '',
        account: row.accountName ?? '',
        amount: row.amount,
        currency,
        snapshot: {
          id: row.id,
          account: row.account,
          date: row.date,
          amount: row.amount,
          payee: row.payee ?? null,
          payeeName: row.payeeName ?? '',
          notes: row.notes ?? null,
        },
      })),
    data,
    notesIndex,
    timeZone,
  );
  return {
    rows: matchedRows,
    unmatchedAvailableOrderCount: countUnmatchedAvailableAmazonOrders(
      data,
      notesIndex,
      matchedRows,
      currency,
      timeZone,
    ),
  };
}
