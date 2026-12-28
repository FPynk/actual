import {
  categorizationFingerprint,
  createCategorizationReceiptEvidence,
  getDefaultSelectedCategorizationCandidateIds,
  planCategorizationApply,
  prepareCategorizationCandidates,
  requestCategorizationProposalsSequentially,
  splitCategorizationProviderBatches,
  toCategorizationGatewayCandidate,
  withCategorizationReceiptEvidence,
} from './finance-categorization';
import type {
  CategorizationTransactionSnapshot,
  PreparedCategorizationCandidate,
} from './finance-categorization';

function expense(
  overrides: Partial<CategorizationTransactionSnapshot> = {},
): CategorizationTransactionSnapshot {
  return {
    accountId: 'account-1',
    accountName: 'Checking',
    amount: -1_299,
    categoryId: null,
    date: '2026-08-01',
    importedPayee: 'CORNER SHOP 123',
    payeeId: 'payee-1',
    payeeName: 'Corner Shop',
    transactionId: 'transaction-1',
    ...overrides,
  };
}

function providerCandidate(
  candidateId: string,
): PreparedCategorizationCandidate {
  return {
    amount: '-12.99',
    amountInteger: -1_299,
    candidateId,
    currency: 'USD',
    date: '2026-08-01',
    description: 'CORNER SHOP 123',
    direction: 'outflow',
    fingerprint: 'fingerprint',
    transactionId: `transaction-${candidateId}`,
    transactionFingerprint: 'transaction-fingerprint',
  };
}

describe('finance categorization', () => {
  it('excludes categorized transactions by default and supports explicit inclusion', () => {
    const transactions = [
      expense(),
      expense({ transactionId: 'categorized', categoryId: 'groceries' }),
    ];
    const defaultResult = prepareCategorizationCandidates({
      transactions,
      includeCategorized: false,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'candidate',
    });
    const includedResult = prepareCategorizationCandidates({
      transactions,
      includeCategorized: true,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'candidate',
    });

    expect(defaultResult.candidates).toHaveLength(1);
    expect(defaultResult.skipped['already-categorized']).toBe(1);
    expect(includedResult.candidates).toHaveLength(2);
  });

  it('uses independent opt-ins for reconciled and already categorized rows', () => {
    const transactions = [
      expense({ transactionId: 'open' }),
      expense({ transactionId: 'locked', reconciled: true }),
      expense({
        transactionId: 'locked-categorized',
        reconciled: true,
        categoryId: 'groceries',
      }),
      expense({
        transactionId: 'locked-transfer',
        reconciled: true,
        transferId: 'linked',
      }),
    ];
    const prepare = (
      includeReconciled: boolean,
      includeCategorized: boolean,
    ) => {
      const options = {
        transactions,
        includeCategorized,
        includeReconciled,
        currency: 'USD',
        decimalPlaces: 2,
        createCandidateId: () => 'candidate',
      };
      return prepareCategorizationCandidates(options).candidates.map(
        candidate => candidate.transactionId,
      );
    };

    expect(prepare(false, false)).toEqual(['open']);
    expect(prepare(false, true)).toEqual(['open']);
    expect(prepare(true, false)).toEqual(['open', 'locked']);
    expect(prepare(true, true)).toEqual([
      'open',
      'locked',
      'locked-categorized',
    ]);
  });

  it('does not apply an opted-in proposal if the reconciliation status changed after review', () => {
    const reviewed = expense({ reconciled: true });
    const options = {
      proposals: [
        {
          transactionId: 'transaction-1',
          categoryId: 'groceries',
          fingerprint: categorizationFingerprint(reviewed),
        },
      ],
      currentTransactions: [expense({ reconciled: false })],
      allowedCategoryIds: new Set(['groceries']),
      includeCategorized: false,
      includeReconciled: true,
    };

    expect(planCategorizationApply(options)).toEqual({
      updates: [],
      skipped: [{ transactionId: 'transaction-1', reason: 'stale' }],
    });
  });

  it('includes Capital One-style separate debit and credit records while excluding zero-value and protected rows', () => {
    const transactions = [
      expense({ transactionId: 'capital-one-credit', amount: 250_000 }),
      expense({ transactionId: 'capital-one-debit', amount: -12_345 }),
      expense({ transactionId: 'zero', amount: 0 }),
      expense({ transactionId: 'transfer', amount: 100, transferId: 'linked' }),
      expense({ transactionId: 'split', amount: 100, isChild: true }),
      expense({ transactionId: 'reconciled', amount: 100, reconciled: true }),
      expense({
        transactionId: 'starting-balance',
        amount: 100,
        startingBalance: true,
      }),
      expense({
        transactionId: 'off-budget',
        amount: 100,
        accountOffBudget: true,
      }),
      expense({ transactionId: 'deleted', amount: 100, deleted: true }),
      expense({
        transactionId: 'undescribed',
        amount: 100,
        importedPayee: '',
        payeeName: '',
      }),
    ];

    const result = prepareCategorizationCandidates({
      transactions,
      includeCategorized: false,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'candidate',
    });

    expect(result.candidates).toMatchObject([
      {
        amount: '2500.00',
        direction: 'inflow',
        transactionId: 'capital-one-credit',
      },
      {
        amount: '-123.45',
        direction: 'outflow',
        transactionId: 'capital-one-debit',
      },
    ]);
    expect(result.skipped).toMatchObject({
      deleted: 1,
      'missing-description': 1,
      'off-budget': 1,
      reconciled: 1,
      split: 1,
      'starting-balance': 1,
      transfer: 1,
      'zero-amount': 1,
    });
  });

  it('uses opaque candidate IDs and omits Actual IDs and notes from provider data', () => {
    const [candidate] = prepareCategorizationCandidates({
      transactions: [expense()],
      includeCategorized: false,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'opaque-candidate',
    }).candidates;

    expect(candidate).toMatchObject({
      amount: '-12.99',
      candidateId: 'opaque-candidate',
      currency: 'USD',
      description: 'CORNER SHOP 123',
      direction: 'outflow',
      payee: 'Corner Shop',
    });
    const providerPayload = toCategorizationGatewayCandidate(candidate);
    expect(providerPayload).not.toHaveProperty('transactionId');
    expect(providerPayload).not.toHaveProperty('fingerprint');
    expect(providerPayload).not.toHaveProperty('notes');
  });

  it('includes multiline purchase notes as evidence for the correct transaction', () => {
    const notes = [
      '[amazon-purchase v1 msg:private-source]',
      'Order: Unknown',
      'Event date: Unknown',
      'Currency: Unknown',
      'Amount: Unknown',
      'Summary: Previously attached hiking boots',
      '[/amazon-purchase]',
    ].join('\n');
    const candidates = prepareCategorizationCandidates({
      transactions: [
        expense({ notes }),
        expense({ transactionId: 'other', notes: 'Bank note' }),
      ],
      includeCategorized: false,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'opaque-candidate',
    }).candidates;
    expect(toCategorizationGatewayCandidate(candidates[0])).toMatchObject({
      notes,
    });
    expect(toCategorizationGatewayCandidate(candidates[1])).toMatchObject({
      notes: 'Bank note',
    });
  });

  it('omits blank notes and limits long notes without splitting Unicode characters', () => {
    const candidates = prepareCategorizationCandidates({
      transactions: [
        expense({ notes: ' \n ' }),
        expense({ transactionId: 'long', notes: '🍎'.repeat(1_001) }),
      ],
      includeCategorized: false,
      currency: 'USD',
      decimalPlaces: 2,
      createCandidateId: () => 'candidate',
    }).candidates;

    expect(toCategorizationGatewayCandidate(candidates[0])).not.toHaveProperty(
      'notes',
    );
    expect(toCategorizationGatewayCandidate(candidates[1])).toMatchObject({
      notes: '🍎'.repeat(1_000),
    });
  });

  it('sends only bounded reviewed receipt evidence and fingerprints it locally', () => {
    const evidence = createCategorizationReceiptEvidence({
      fingerprint: 'receipt-fingerprint',
      id: 'receipt-id',
      merchant: 'Corner Shop',
      transcript: '🍎'.repeat(5_000),
      transcriptRevision: 1,
    });
    expect(evidence).toMatchObject({
      fingerprint: expect.stringContaining('receipt-fingerprint'),
      merchant: 'Corner Shop',
      truncated: true,
    });
    expect(
      new TextEncoder().encode(JSON.stringify(evidence)).byteLength,
    ).toBeLessThanOrEqual(8 * 1024);
    expect(Array.from(evidence?.transcript ?? '').length).toBeGreaterThan(0);
    expect(Array.from(evidence?.transcript ?? '').length).toBeLessThan(4_000);

    const candidate = withCategorizationReceiptEvidence(
      providerCandidate('receipt'),
      {
        fingerprint: 'receipt-fingerprint',
        id: 'receipt-id',
        merchant: 'Corner Shop',
        transcript: 'Apples, milk, and bread',
        transcriptRevision: 1,
      },
    );
    const providerPayload = toCategorizationGatewayCandidate(candidate);
    expect(providerPayload).toMatchObject({
      receipt: {
        merchant: 'Corner Shop',
        transcript: 'Apples, milk, and bread',
      },
    });
    expect(JSON.stringify(providerPayload)).not.toContain(
      'receipt-fingerprint',
    );
    expect(candidate.fingerprint).not.toBe('fingerprint');
  });

  it('invalidates the local preview even when only unrelated notes change', () => {
    const preview = expense({ notes: 'private before' });
    expect(
      categorizationFingerprint(expense({ notes: 'private after' })),
    ).not.toBe(categorizationFingerprint(preview));
  });

  it('chunks no more than 25 candidates and requests batches sequentially', async () => {
    const candidates = Array.from({ length: 51 }, (_, index) =>
      providerCandidate(String(index)),
    );
    expect(
      splitCategorizationProviderBatches(candidates).map(x => x.length),
    ).toEqual([25, 25, 1]);

    let activeRequests = 0;
    let maximumActiveRequests = 0;
    const requestedBatchSizes: number[] = [];
    const proposals = await requestCategorizationProposalsSequentially({
      candidates,
      allowedCategoryIds: new Set(['groceries']),
      requestBatch: async batch => {
        activeRequests++;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        requestedBatchSizes.push(batch.length);
        await Promise.resolve();
        activeRequests--;
        return batch.map(candidate => ({
          candidateId: candidate.candidateId,
          categoryId: 'groceries',
          confidence: 'high' as const,
          explanation: 'Matches the merchant.',
        }));
      },
    });

    expect(proposals).toEqual({
      outcome: 'complete',
      failedCandidateCount: 0,
      proposals: expect.arrayContaining([
        expect.objectContaining({ candidateId: '0' }),
      ]),
    });
    expect(proposals.proposals).toHaveLength(51);
    expect(requestedBatchSizes).toEqual([25, 25, 1]);
    expect(maximumActiveRequests).toBe(1);
  });

  it.each([
    { failedStart: '0', firstResult: '25' },
    { failedStart: '25', firstResult: '0' },
  ])(
    'continues after the failed batch starting at $failedStart',
    async ({ failedStart, firstResult }) => {
      const requestedBatches: string[] = [];
      const candidates = Array.from({ length: 51 }, (_, index) =>
        providerCandidate(String(index)),
      );
      const result = await requestCategorizationProposalsSequentially({
        candidates,
        allowedCategoryIds: new Set(['groceries']),
        requestBatch: async batch => {
          requestedBatches.push(batch[0].candidateId);
          if (batch[0].candidateId === failedStart) {
            throw new Error('network-failure');
          }
          return batch.map(candidate => ({
            candidateId: candidate.candidateId,
            categoryId: 'groceries',
            confidence: 'high' as const,
            explanation: 'Matches the merchant.',
          }));
        },
      });

      expect(requestedBatches).toEqual(['0', '25', '50']);
      expect(result.outcome).toBe('failed');
      expect(result.failedCandidateCount).toBe(25);
      expect(result.proposals).toHaveLength(26);
      expect(result.proposals[0]?.candidateId).toBe(firstResult);
      expect(result.proposals.at(-1)?.candidateId).toBe('50');
    },
  );

  it('stops on a confirmed setup failure without attempting later batches', async () => {
    const requestBatch = vi.fn(async () => ({
      error: 'provider-authentication-failed',
    }));
    const result = await requestCategorizationProposalsSequentially({
      candidates: Array.from({ length: 51 }, (_, index) =>
        providerCandidate(String(index)),
      ),
      allowedCategoryIds: new Set(['groceries']),
      requestBatch,
    });

    expect(requestBatch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      outcome: 'setup-failed',
      setupFailure: 'provider-authentication-failed',
      failedCandidateCount: 25,
      proposals: [],
    });
  });

  it('attempts every batch when all provider failures are not confirmed setup errors', async () => {
    const requestBatch = vi.fn(async () => ({ error: 'provider-incomplete' }));
    const result = await requestCategorizationProposalsSequentially({
      candidates: Array.from({ length: 26 }, (_, index) =>
        providerCandidate(String(index)),
      ),
      allowedCategoryIds: new Set(['groceries']),
      requestBatch,
    });
    expect(requestBatch).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      outcome: 'failed',
      failedCandidateCount: 26,
      proposals: [],
    });
  });

  it('stops before later batches after cancellation and keeps completed batches', async () => {
    const candidates = Array.from({ length: 51 }, (_, index) =>
      providerCandidate(String(index)),
    );
    const controller = new AbortController();
    const requestedBatchSizes: number[] = [];
    const result = await requestCategorizationProposalsSequentially({
      candidates,
      allowedCategoryIds: new Set(['groceries']),
      signal: controller.signal,
      requestBatch: async batch => {
        requestedBatchSizes.push(batch.length);
        controller.abort();
        return batch.map(candidate => ({
          candidateId: candidate.candidateId,
          categoryId: 'groceries',
          confidence: 'high' as const,
          explanation: 'Matches the merchant.',
        }));
      },
    });

    expect(result.outcome).toBe('aborted');
    expect(result.failedCandidateCount).toBe(0);
    expect(result.proposals).toHaveLength(25);
    expect(requestedBatchSizes).toEqual([25]);
  });

  it('rejects a malformed batch without discarding the next valid batch', async () => {
    const result = await requestCategorizationProposalsSequentially({
      candidates: Array.from({ length: 26 }, (_, index) =>
        providerCandidate(String(index)),
      ),
      allowedCategoryIds: new Set(['groceries']),
      requestBatch: async batch =>
        batch.map((candidate, index) => ({
          candidateId:
            batch[0].candidateId === '0' && index === 0
              ? 'unknown'
              : candidate.candidateId,
          categoryId: 'groceries',
          confidence: 'high' as const,
          explanation: 'Matches the merchant.',
        })),
    });

    expect(result).toEqual({
      outcome: 'failed',
      failedCandidateCount: 25,
      proposals: [expect.objectContaining({ candidateId: '25' })],
    });
  });

  it('preselects only high-confidence proposals with a category', () => {
    expect(
      getDefaultSelectedCategorizationCandidateIds([
        {
          candidateId: 'high',
          categoryId: 'groceries',
          confidence: 'high',
          explanation: 'Strong match.',
        },
        {
          candidateId: 'medium',
          categoryId: 'groceries',
          confidence: 'medium',
          explanation: 'Possible match.',
        },
        {
          candidateId: 'none',
          categoryId: null,
          confidence: 'high',
          explanation: 'No suitable category.',
        },
      ]),
    ).toEqual(new Set(['high']));
  });

  it('partially applies valid rows while skipping stale and disallowed proposals', () => {
    const valid = expense();
    const stale = expense({ transactionId: 'stale' });
    const disallowed = expense({ transactionId: 'disallowed' });

    const result = planCategorizationApply({
      proposals: [
        {
          transactionId: valid.transactionId,
          categoryId: 'groceries',
          fingerprint: categorizationFingerprint(valid),
        },
        {
          transactionId: stale.transactionId,
          categoryId: 'groceries',
          fingerprint: categorizationFingerprint(stale),
        },
        {
          transactionId: disallowed.transactionId,
          categoryId: 'travel',
          fingerprint: categorizationFingerprint(disallowed),
        },
      ],
      currentTransactions: [valid, { ...stale, amount: -2_000 }, disallowed],
      allowedCategoryIds: new Set(['groceries']),
      includeCategorized: false,
    });

    expect(result.updates).toEqual([
      { id: 'transaction-1', category: 'groceries' },
    ]);
    expect(result.skipped).toEqual([
      { transactionId: 'stale', reason: 'stale' },
      { transactionId: 'disallowed', reason: 'category-not-allowed' },
    ]);
  });

  it('allows configured income and expense categories for positive inflows and refunds', () => {
    const income = expense({ amount: 250_000, transactionId: 'paycheck' });
    const refund = expense({ amount: 2_499, transactionId: 'refund' });
    const result = planCategorizationApply({
      proposals: [
        {
          transactionId: income.transactionId,
          categoryId: 'salary',
          fingerprint: categorizationFingerprint(income),
        },
        {
          transactionId: refund.transactionId,
          categoryId: 'groceries',
          fingerprint: categorizationFingerprint(refund),
        },
      ],
      currentTransactions: [income, refund],
      allowedCategoryIds: new Set(['salary', 'groceries']),
      includeCategorized: false,
    });

    expect(result).toEqual({
      skipped: [],
      updates: [
        { id: 'paycheck', category: 'salary' },
        { id: 'refund', category: 'groceries' },
      ],
    });
  });
});
