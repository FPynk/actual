import * as db from '#server/db';
import { runHandler, runMutator } from '#server/mutators';
import * as prefs from '#server/prefs';
import { clearUndo, redo, undo } from '#server/undo';
import { categorizationFingerprint } from '#shared/finance-categorization';
import { withFinanceReviewDecision } from '#shared/finance-metadata';
import { detectRecurringPayments } from '#shared/finance/recurring-detector';
import { financeCategorizationPreferenceId } from '#types/finance';

import {
  app,
  isReconciliationDecision,
  isRecurringReviewDecision,
  reopenRecurringReviewDecision,
  saveRecurringReviewDecision,
} from './app';

async function prepareDuplicatePair() {
  await db.insertCategoryGroup({
    id: 'expenses',
    name: 'Expenses',
    is_income: 0,
  });
  await db.insertCategory({
    id: 'provider-category',
    name: 'Provider category',
    cat_group: 'expenses',
    is_income: 0,
  });
  await db.insertCategory({
    id: 'manual-category',
    name: 'Manual category',
    cat_group: 'expenses',
    is_income: 0,
  });
  await db.insertAccount({ id: 'checking', name: 'Checking' });
  await db.insertPayee({ id: 'provider-payee', name: 'Corner Shop' });
  await db.insertPayee({ id: 'manual-payee', name: 'Corner Shop' });

  await db.insertTransaction({
    id: 'provider',
    account: 'checking',
    amount: -1299,
    category: 'provider-category',
    date: '2026-07-10',
    imported_id: 'bank-123',
    imported_payee: 'CORNER SHOP',
    notes: 'Provider note',
    payee: 'provider-payee',
  });
  await db.insertTransaction({
    id: 'manual',
    account: 'checking',
    amount: -1299,
    category: 'manual-category',
    date: '2026-07-10',
    notes: 'User note',
    payee: 'manual-payee',
  });
}

async function currentTransactions() {
  return db.all<db.DbViewTransaction>(
    'SELECT * FROM v_transactions WHERE tombstone = 0 ORDER BY id',
  );
}

test('runtime-validates every native reconciliation decision value', () => {
  expect(isReconciliationDecision('merge')).toBe(true);
  expect(isReconciliationDecision('keep-both')).toBe(true);
  expect(isReconciliationDecision('deferred')).toBe(true);
  expect(isReconciliationDecision('unknown')).toBe(false);
});

describe('native reconciliation ledger decisions', () => {
  async function insertSecondDuplicatePair(amount = -3999) {
    for (const id of ['second-left', 'second-right']) {
      await db.insertTransaction({
        id,
        account: 'checking',
        amount,
        date: '2026-07-10',
        payee: 'manual-payee',
      });
    }
  }

  beforeEach(async () => {
    await global.emptyDatabase()();
    prefs.unloadPrefs();
    await prefs.loadPrefs();
    clearUndo();
    await prepareDuplicatePair();
  });

  afterEach(async () => {
    prefs.unloadPrefs();
    clearUndo();
    await global.emptyDatabase()();
  });

  test('merges through one undoable action while preserving manual fields', async () => {
    const [candidate] = await app.handlers['finance/reconciliation-list']();

    const result = await runHandler(
      app.handlers['finance/reconciliation-decide'],
      {
        candidateKey: candidate.candidateKey,
        decision: 'merge',
        fingerprint: candidate.fingerprint,
      },
    );

    expect(result).toEqual({
      keptTransactionId: 'provider',
      status: 'merged',
    });
    expect(await currentTransactions()).toMatchObject([
      {
        id: 'provider',
        category: 'manual-category',
        imported_id: 'bank-123',
        notes: 'User note',
        payee: 'manual-payee',
      },
    ]);

    await runMutator(() => undo());

    expect(await currentTransactions()).toHaveLength(2);
  });

  test('returns stale and changes nothing after reviewed evidence changes', async () => {
    const [candidate] = await app.handlers['finance/reconciliation-list']();
    await db.updateTransaction({ id: 'manual', notes: 'Changed after review' });
    const beforeDecision = await currentTransactions();

    const result = await runHandler(
      app.handlers['finance/reconciliation-decide'],
      {
        candidateKey: candidate.candidateKey,
        decision: 'merge',
        fingerprint: candidate.fingerprint,
      },
    );

    expect(result).toEqual({ status: 'stale' });
    expect(await currentTransactions()).toEqual(beforeDecision);
  });

  test('keeps an explicit keep-both choice through later undo actions', async () => {
    const [candidate] = await app.handlers['finance/reconciliation-list']();

    await runHandler(app.handlers['finance/reconciliation-decide'], {
      candidateKey: candidate.candidateKey,
      decision: 'keep-both',
      fingerprint: candidate.fingerprint,
    });
    await runMutator(() => undo());

    expect(await currentTransactions()).toHaveLength(2);
    expect(await app.handlers['finance/reconciliation-list']()).toEqual([]);
  });

  test('merges independent duplicate pairs as one undoable action', async () => {
    await insertSecondDuplicatePair();
    const before = await currentTransactions();
    const candidates = await app.handlers['finance/reconciliation-list']();
    expect(candidates).toHaveLength(2);

    const result = await runHandler(
      app.handlers['finance/reconciliation-merge-batch'],
      candidates.map(({ candidateKey, fingerprint }) => ({
        candidateKey,
        fingerprint,
      })),
    );

    expect(result).toEqual({ status: 'merged', count: 2 });
    expect(await currentTransactions()).toMatchObject([
      { id: 'provider', imported_id: 'bank-123', notes: 'User note' },
      { id: 'second-right' },
    ]);
    await runMutator(() => undo());
    expect(await currentTransactions()).toEqual(before);
  });

  test('leaves the entire batch unchanged if one pair is stale', async () => {
    await insertSecondDuplicatePair();
    const candidates = await app.handlers['finance/reconciliation-list']();
    await db.updateTransaction({ id: 'second-left', notes: 'New evidence' });
    const before = await currentTransactions();

    expect(
      await runHandler(
        app.handlers['finance/reconciliation-merge-batch'],
        candidates,
      ),
    ).toEqual({ status: 'stale' });
    expect(await currentTransactions()).toEqual(before);
  });

  test('merges only the supplied pairs at the cutoff and undoes them together', async () => {
    await insertSecondDuplicatePair();
    for (const id of ['unselected-left', 'unselected-right']) {
      await db.insertTransaction({
        id,
        account: 'checking',
        amount: -4999,
        date: '2026-07-10',
        payee: 'manual-payee',
      });
    }
    const before = await currentTransactions();
    const candidates = await app.handlers['finance/reconciliation-list']();
    expect(candidates.map(candidate => candidate.score)).toEqual([95, 95, 95]);
    const selections = candidates.filter(
      candidate => candidate.amount !== -4999,
    );

    expect(
      await runHandler(app.handlers['finance/reconciliation-merge-by-score'], {
        minimumScore: 95,
        selections,
      }),
    ).toEqual({ status: 'merged', count: 2 });
    expect(
      (await currentTransactions()).map(transaction => transaction.id),
    ).toEqual([
      'provider',
      'second-right',
      'unselected-left',
      'unselected-right',
    ]);
    await runMutator(() => undo());
    expect(await currentTransactions()).toEqual(before);
  });

  test('rejects the score merge when a competing match appears after review', async () => {
    await insertSecondDuplicatePair();
    const selections = await app.handlers['finance/reconciliation-list']();
    await db.insertTransaction({
      id: 'another-potential-match',
      account: 'checking',
      amount: -3999,
      date: '2026-07-11',
      payee: 'manual-payee',
    });
    const before = await currentTransactions();

    expect(
      await runHandler(app.handlers['finance/reconciliation-merge-by-score'], {
        minimumScore: 95,
        selections,
      }),
    ).toEqual({ status: 'stale' });
    expect(await currentTransactions()).toEqual(before);
  });

  test('does not merge a pair with conflicting import IDs by score', async () => {
    await db.updateTransaction({ id: 'manual', imported_id: 'bank-distinct' });
    const selections = await app.handlers['finance/reconciliation-list']();
    const before = await currentTransactions();
    expect(selections[0]).toMatchObject({ score: 95 });

    expect(
      await runHandler(app.handlers['finance/reconciliation-merge-by-score'], {
        minimumScore: 95,
        selections,
      }),
    ).toEqual({ status: 'stale' });
    expect(await currentTransactions()).toEqual(before);
  });

  test('does not score-merge a visible pair with unresolved deferred competitors', async () => {
    await db.insertTransaction({
      id: 'repeat',
      account: 'checking',
      amount: -1299,
      date: '2026-07-11',
      payee: 'manual-payee',
    });
    const candidates = await app.handlers['finance/reconciliation-list']();
    const deferred = candidates.filter(candidate =>
      candidate.transactionIds.includes('repeat'),
    );
    expect(deferred).toHaveLength(2);
    for (const candidate of deferred) {
      await runHandler(app.handlers['finance/reconciliation-decide'], {
        candidateKey: candidate.candidateKey,
        fingerprint: candidate.fingerprint,
        decision: 'deferred',
      });
    }
    const selections = await app.handlers['finance/reconciliation-list']();
    const before = await currentTransactions();
    expect(selections).toHaveLength(1);

    expect(
      await runHandler(app.handlers['finance/reconciliation-merge-by-score'], {
        minimumScore: 95,
        selections,
      }),
    ).toEqual({ status: 'stale' });
    expect(await currentTransactions()).toEqual(before);
  });

  test('redo cannot replay a score merge rolled back by the database', async () => {
    const selections = await app.handlers['finance/reconciliation-list']();
    const before = await currentTransactions();
    const transaction = db.transaction;
    const failure = vi
      .spyOn(db, 'transaction')
      .mockImplementationOnce(callback =>
        transaction(() => {
          callback();
          throw new Error('Synthetic ledger rollback');
        }),
      );

    try {
      await expect(
        runHandler(app.handlers['finance/reconciliation-merge-by-score'], {
          minimumScore: 95,
          selections,
        }),
      ).rejects.toThrow('Synthetic ledger rollback');
    } finally {
      failure.mockRestore();
    }

    expect(await currentTransactions()).toEqual(before);
    await runMutator(() => undo());
    await runMutator(() => redo());
    expect(await currentTransactions()).toEqual(before);
  });

  test.each([96, 95.5, 121])(
    'does not merge a score-95 pair at threshold %s',
    async minimumScore => {
      const selections = await app.handlers['finance/reconciliation-list']();
      const before = await currentTransactions();

      const result = await runHandler(
        app.handlers['finance/reconciliation-merge-by-score'],
        {
          minimumScore,
          selections,
        },
      );

      expect(result.status).not.toBe('merged');
      expect(await currentTransactions()).toEqual(before);
    },
  );

  test('does not commit staged edits when a later pair throws', async () => {
    await insertSecondDuplicatePair();
    const candidates = await app.handlers['finance/reconciliation-list']();
    const before = await currentTransactions();
    const updateTransaction = db.updateTransaction;
    const failure = vi
      .spyOn(db, 'updateTransaction')
      .mockImplementation(transaction => {
        if (transaction.id === 'second-right') {
          throw new Error('Synthetic merge failure');
        }
        return updateTransaction(transaction);
      });

    try {
      await expect(
        runHandler(
          app.handlers['finance/reconciliation-merge-batch'],
          candidates,
        ),
      ).rejects.toThrow('Synthetic merge failure');
    } finally {
      failure.mockRestore();
    }

    expect(await currentTransactions()).toEqual(before);
    await db.updateTransaction({ id: 'second-right', notes: 'Later edit' });
    expect(await currentTransactions()).toEqual(
      before.map(transaction =>
        transaction.id === 'second-right'
          ? { ...transaction, notes: 'Later edit' }
          : transaction,
      ),
    );
  });

  test('rejects a batch that reuses a transaction across pairs', async () => {
    await insertSecondDuplicatePair(-1299);
    const before = await currentTransactions();
    const candidates = await app.handlers['finance/reconciliation-list']();
    const overlapping = candidates.filter(candidate =>
      candidate.transactionIds.includes('manual'),
    );
    expect(overlapping).toHaveLength(3);

    expect(
      await runHandler(
        app.handlers['finance/reconciliation-merge-batch'],
        overlapping,
      ),
    ).toEqual({ status: 'conflict' });
    expect(await currentTransactions()).toEqual(before);
  });
});

describe('recurring finance review decisions', () => {
  beforeEach(async () => {
    await prefs.loadPrefs();
  });

  afterEach(() => {
    prefs.unloadPrefs();
  });

  it('persists deferred, rejected, and applied decisions by full candidate key', async () => {
    await saveRecurringReviewDecision({
      candidateKey: '["account-1","payee-1","monthly"]',
      decision: 'deferred',
    });
    await saveRecurringReviewDecision({
      candidateKey: '["account-2","payee-1","monthly"]',
      decision: 'rejected',
    });
    await saveRecurringReviewDecision({
      candidateKey: '["account-3","payee-1","monthly"]',
      decision: 'applied',
    });

    expect(
      prefs.getFinanceMetadata().reviewDecisions.map(record => ({
        candidateKey: record.candidateKey,
        decision: record.decision,
      })),
    ).toEqual([
      {
        candidateKey: '["account-1","payee-1","monthly"]',
        decision: 'deferred',
      },
      {
        candidateKey: '["account-2","payee-1","monthly"]',
        decision: 'rejected',
      },
      {
        candidateKey: '["account-3","payee-1","monthly"]',
        decision: 'applied',
      },
    ]);
  });

  it('reopens only the matching recurring decision', async () => {
    await prefs.saveFinanceMetadata(
      withFinanceReviewDecision(prefs.getFinanceMetadata(), {
        candidateKey: 'reconciliation:duplicate-1',
        decision: 'applied',
        feature: 'reconciliation',
        updatedAt: '2026-08-02T12:00:00.000Z',
      }),
    );
    await saveRecurringReviewDecision({
      candidateKey: '["account","payee","monthly"]',
      decision: 'deferred',
    });

    await reopenRecurringReviewDecision({
      candidateKey: '["account","payee","monthly"]',
    });

    expect(prefs.getFinanceMetadata().reviewDecisions).toEqual([
      {
        candidateKey: 'reconciliation:duplicate-1',
        decision: 'applied',
        feature: 'reconciliation',
        updatedAt: '2026-08-02T12:00:00.000Z',
      },
    ]);
  });

  it('rejects decisions that belong to other finance workflows', () => {
    expect(isRecurringReviewDecision('deferred')).toBe(true);
    expect(isRecurringReviewDecision('keep-both')).toBe(false);
  });
});

describe('native recurring schedule apply', () => {
  const recurringTransactions = [
    { date: '2026-05-05', id: 'subscription-may' },
    { date: '2026-06-05', id: 'subscription-june' },
    { date: '2026-07-05', id: 'subscription-july' },
  ] as const;

  beforeEach(async () => {
    await global.emptyDatabase()();
    prefs.unloadPrefs();
    await prefs.loadPrefs();
    clearUndo();
    await db.insertAccount({ id: 'recurring-checking', name: 'Checking' });
    await db.insertPayee({ id: 'streaming-payee', name: 'Example Streaming' });
    for (const transaction of recurringTransactions) {
      await db.insertTransaction({
        ...transaction,
        account: 'recurring-checking',
        amount: -1299,
        payee: 'streaming-payee',
      });
    }
  });

  afterEach(async () => {
    prefs.unloadPrefs();
    clearUndo();
    await global.emptyDatabase()();
  });

  it('creates one native schedule and removes it with one undo', async () => {
    const [candidate] = detectRecurringPayments(
      recurringTransactions.map(transaction => ({
        accountId: 'recurring-checking',
        amount: -1299,
        date: transaction.date,
        id: transaction.id,
        isReconciled: false,
        isSplitParent: false,
        isStartingBalance: false,
        isTombstone: false,
        isTransfer: false,
        payeeId: 'streaming-payee',
        payeeName: 'Example Streaming',
      })),
    );

    const result = await runHandler(app.handlers['finance/recurring/apply'], {
      candidateKey: candidate.candidateKey,
      evidenceFingerprint: candidate.evidenceFingerprint,
    });

    expect(result).toMatchObject({ status: 'created' });
    if (result.status !== 'created') {
      throw new Error('Expected the recurring review to create a schedule.');
    }
    expect(
      await db.all<{ id: string }>(
        'SELECT id FROM schedules WHERE tombstone = 0',
      ),
    ).toEqual([{ id: result.scheduleId }]);

    await runMutator(() => undo());

    expect(
      await db.all('SELECT id FROM schedules WHERE tombstone = 0'),
    ).toEqual([]);
  });
});

describe('native categorization apply', () => {
  beforeEach(async () => {
    await global.emptyDatabase()();
    prefs.unloadPrefs();
    await prefs.loadPrefs();
    clearUndo();
    await db.insertCategoryGroup({
      id: 'categorization-expenses',
      name: 'Expenses',
      is_income: 0,
    });
    await db.insertCategory({
      id: 'categorization-groceries',
      name: 'Groceries',
      cat_group: 'categorization-expenses',
      is_income: 0,
    });
    await db.insertCategoryGroup({
      id: 'categorization-income',
      name: 'Income',
      is_income: 1,
    });
    await db.insertCategory({
      id: 'categorization-salary',
      name: 'Salary',
      cat_group: 'categorization-income',
      is_income: 1,
    });
    await db.insertAccount({ id: 'categorization-checking', name: 'Checking' });
    await db.insertPayee({ id: 'categorization-market', name: 'Market' });
    await db.insertPayee({ id: 'categorization-employer', name: 'Employer' });
    await db.insertTransaction({
      id: 'categorization-transaction',
      account: 'categorization-checking',
      amount: -2499,
      category: null,
      date: '2026-08-02',
      imported_payee: 'MARKET 123',
      payee: 'categorization-market',
    });
    await db.insertTransaction({
      id: 'categorization-deposit',
      account: 'categorization-checking',
      amount: 250_000,
      category: null,
      date: '2026-08-03',
      imported_payee: 'PAYROLL DEPOSIT',
      payee: 'categorization-employer',
    });
    db.runQuery('INSERT INTO preferences (id, value) VALUES (?, ?)', [
      financeCategorizationPreferenceId,
      JSON.stringify({
        categoryIds: ['categorization-groceries', 'categorization-salary'],
      }),
    ]);
  });

  afterEach(async () => {
    prefs.unloadPrefs();
    clearUndo();
    await global.emptyDatabase()();
  });

  it('only changes categories on opted-in reconciled rows and preserves the lock through undo', async () => {
    const id = 'categorization-transaction';
    const categorizedId = 'categorization-deposit';
    await db.updateTransaction({
      id,
      reconciled: true,
      cleared: true,
      notes: 'Verified purchase',
    });
    await db.updateTransaction({
      id: categorizedId,
      category: 'categorization-groceries',
      reconciled: true,
      cleared: true,
    });
    const original = await db.getTransaction(id);
    const originalCategorized = await db.getTransaction(categorizedId);
    const proposals = [
      {
        transactionId: id,
        categoryId: 'categorization-groceries',
        fingerprint: categorizationFingerprint({
          accountId: 'categorization-checking',
          accountName: 'Checking',
          amount: -2499,
          categoryId: null,
          date: '2026-08-02',
          importedPayee: 'MARKET 123',
          notes: 'Verified purchase',
          payeeId: 'categorization-market',
          payeeName: 'Market',
          reconciled: true,
          transactionId: id,
        }),
      },
      {
        transactionId: categorizedId,
        categoryId: 'categorization-salary',
        fingerprint: categorizationFingerprint({
          accountId: 'categorization-checking',
          accountName: 'Checking',
          amount: 250_000,
          categoryId: 'categorization-groceries',
          date: '2026-08-03',
          importedPayee: 'PAYROLL DEPOSIT',
          payeeId: 'categorization-employer',
          payeeName: 'Employer',
          reconciled: true,
          transactionId: categorizedId,
        }),
      },
    ];
    const apply = (
      includeCategorized: boolean,
      includeReconciled?: boolean,
    ) => {
      const options = { proposals, includeCategorized, includeReconciled };
      return runHandler(app.handlers['finance-categorization-apply'], options);
    };

    expect(await apply(true)).toEqual({
      appliedTransactionIds: [],
      skipped: [
        { transactionId: id, reason: 'reconciled' },
        { transactionId: categorizedId, reason: 'reconciled' },
      ],
    });

    expect(await apply(false, true)).toEqual({
      appliedTransactionIds: [id],
      skipped: [
        { transactionId: categorizedId, reason: 'already-categorized' },
      ],
    });
    expect(await db.getTransaction(id)).toEqual({
      ...original,
      category: 'categorization-groceries',
    });
    expect(await db.getTransaction(categorizedId)).toEqual(originalCategorized);
    await runMutator(() => undo());
    expect(await db.getTransaction(id)).toEqual(original);

    expect(await apply(true, true)).toEqual({
      appliedTransactionIds: [id, categorizedId],
      skipped: [],
    });
    expect(await db.getTransaction(categorizedId)).toEqual({
      ...originalCategorized,
      category: 'categorization-salary',
    });
    await runMutator(() => undo());
    expect(await db.getTransaction(id)).toEqual(original);
    expect(await db.getTransaction(categorizedId)).toEqual(originalCategorized);
  });

  it('rejects a non-boolean reconciliation opt-in', async () => {
    await expect(
      Reflect.apply(app.handlers['finance-categorization-apply'], undefined, [
        { includeCategorized: false, includeReconciled: 'true', proposals: [] },
      ]),
    ).rejects.toThrow('Invalid categorization apply request');
  });

  it('applies a mixed outflow and inflow batch and restores both with one undo', async () => {
    const result = await runHandler(
      app.handlers['finance-categorization-apply'],
      {
        includeCategorized: false,
        proposals: [
          {
            categoryId: 'categorization-groceries',
            fingerprint: categorizationFingerprint({
              accountId: 'categorization-checking',
              accountName: 'Checking',
              amount: -2499,
              categoryId: null,
              date: '2026-08-02',
              importedPayee: 'MARKET 123',
              payeeId: 'categorization-market',
              payeeName: 'Market',
              transactionId: 'categorization-transaction',
            }),
            transactionId: 'categorization-transaction',
          },
          {
            categoryId: 'categorization-salary',
            fingerprint: categorizationFingerprint({
              accountId: 'categorization-checking',
              accountName: 'Checking',
              amount: 250_000,
              categoryId: null,
              date: '2026-08-03',
              importedPayee: 'PAYROLL DEPOSIT',
              payeeId: 'categorization-employer',
              payeeName: 'Employer',
              transactionId: 'categorization-deposit',
            }),
            transactionId: 'categorization-deposit',
          },
        ],
      },
    );

    expect(result).toEqual({
      appliedTransactionIds: [
        'categorization-transaction',
        'categorization-deposit',
      ],
      skipped: [],
    });
    expect(
      (await db.getTransaction('categorization-transaction'))?.category,
    ).toBe('categorization-groceries');
    expect((await db.getTransaction('categorization-deposit'))?.category).toBe(
      'categorization-salary',
    );

    await runMutator(() => undo());

    expect(
      (await db.getTransaction('categorization-transaction'))?.category,
    ).toBeNull();
    expect(
      (await db.getTransaction('categorization-deposit'))?.category,
    ).toBeNull();
  });
});
