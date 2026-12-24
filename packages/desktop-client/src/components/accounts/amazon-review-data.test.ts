import { q } from '@actual-app/core/shared/query';
import { expect, test, vi } from 'vitest';

import * as queries from '#queries/aqlQuery';

import { findAmazonRegisterMatches } from './amazon-review-data';

test('queries checked rows without expanding a checked split child into its parent', async () => {
  const read = vi.spyOn(queries, 'aqlQuery').mockResolvedValue({
    data: [],
    dependencies: [],
  });
  try {
    const matches = await findAmazonRegisterMatches({
      scope: q('transactions').options({ splits: 'grouped' }),
      selectedIds: ['child-only'],
      currency: 'USD',
      signal: new AbortController().signal,
      data: {
        orderItems: [],
        refunds: null,
        hasDestinations: false,
        skipped: { cancelled: 0, zeroQuantity: 0, refunds: 0 },
      },
    });
    const registerRead = read.mock.calls[0]?.[0]?.serialize();
    expect(registerRead?.tableOptions.splits).toBe('none');
    expect(registerRead?.filterExpressions).toEqual([
      { id: { $oneof: ['child-only'] } },
    ]);
    expect(matches).toEqual([]);
  } finally {
    read.mockRestore();
  }
});
