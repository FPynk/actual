import {
  getFinanceMetadata,
  getPrefs,
  loadPrefs,
  saveFinanceMetadata,
  savePrefs,
  unloadPrefs,
} from './prefs';

afterEach(() => {
  unloadPrefs();
});

describe('native finance metadata preferences', () => {
  test('ignores retired import metadata during review but preserves it on save', async () => {
    const legacyReview = { feature: 'amazon' as const, candidateKey: 'legacy' };
    const legacyOrders = [{ orderId: 'synthetic-order' }];
    await loadPrefs();
    await savePrefs({
      finance: {
        amazonOrders: legacyOrders,
        reviewDecisions: [legacyReview],
        version: 1,
      },
    });

    expect(getFinanceMetadata()).toEqual({ reviewDecisions: [], version: 1 });

    const recurringDecision = {
      candidateKey: 'recurring:monthly',
      decision: 'deferred' as const,
      feature: 'recurring' as const,
      updatedAt: '2026-08-01T12:00:00.000Z',
    };
    await saveFinanceMetadata({
      ...getFinanceMetadata(),
      reviewDecisions: [recurringDecision],
    });
    expect(getPrefs().finance).toEqual({
      amazonOrders: legacyOrders,
      reviewDecisions: [legacyReview, recurringDecision],
      version: 1,
    });
    expect(getFinanceMetadata().reviewDecisions).toEqual([recurringDecision]);
  });

  test('keeps reviewed-finance metadata in Actual budget preferences', async () => {
    await loadPrefs();
    await saveFinanceMetadata({
      reviewDecisions: [
        {
          candidateKey: 'reconciliation:duplicate-1',
          decision: 'keep-both',
          feature: 'reconciliation',
          updatedAt: '2026-08-01T12:00:00.000Z',
        },
      ],
      version: 1,
    });

    expect(getFinanceMetadata()).toEqual({
      reviewDecisions: [
        {
          candidateKey: 'reconciliation:duplicate-1',
          decision: 'keep-both',
          feature: 'reconciliation',
          updatedAt: '2026-08-01T12:00:00.000Z',
        },
      ],
      version: 1,
    });
  });
});
