import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getCurrentMutatorRequestId,
  mutator,
  runHandler,
  runMutator,
} from './mutators';

describe('runHandler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for a running mutator before closing the budget', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    let finishMutation: (() => void) | undefined;
    const mutationCanFinish = new Promise<void>(resolve => {
      finishMutation = resolve;
    });
    const blockedMutation = mutator(async () => {
      expect(getCurrentMutatorRequestId()).toBe('edit-from-tab-a');
      events.push('mutation-started');
      await mutationCanFinish;
      expect(getCurrentMutatorRequestId()).toBe('edit-from-tab-a');
      events.push('mutation-finished');
    });
    const closeBudget = async () => {
      events.push('budget-closed');
    };

    const mutation = runHandler(blockedMutation, undefined, {
      name: 'blocked-mutation',
      requestId: 'edit-from-tab-a',
    });
    await Promise.resolve();
    const close = runHandler(closeBudget, undefined, { name: 'close-budget' });

    try {
      await vi.advanceTimersByTimeAsync(200);
      expect(events).toEqual(['mutation-started']);
    } finally {
      finishMutation?.();
      await mutation;
      await vi.advanceTimersByTimeAsync(100);
      await close;
    }

    expect(events).toEqual([
      'mutation-started',
      'mutation-finished',
      'budget-closed',
    ]);
  });
});

describe('getCurrentMutatorRequestId', () => {
  it('returns undefined when no mutator is running', () => {
    expect(getCurrentMutatorRequestId()).toBeUndefined();
  });

  it('preserves the request ID while a mutator is running', async () => {
    await runMutator(
      async () => {
        expect(getCurrentMutatorRequestId()).toBe('edit-from-tab-a');

        await Promise.resolve();

        expect(getCurrentMutatorRequestId()).toBe('edit-from-tab-a');
      },
      { requestId: 'edit-from-tab-a' },
    );

    expect(getCurrentMutatorRequestId()).toBeUndefined();
  });
});
