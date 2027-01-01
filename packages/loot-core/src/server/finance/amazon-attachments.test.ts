import * as connection from '#platform/server/connection';
import * as db from '#server/db';
import { runHandler, runMutator } from '#server/mutators';
import * as sync from '#server/sync';
import { clearUndo, redo, undo, withUndo } from '#server/undo';

import { app } from './app';

const token = 'synthetic-batch-token-123';
const selection = (id: string, orderId: string) => ({
  snapshot: {
    id,
    account: 'checking',
    date: '2026-12-01',
    amount: -500,
    payee: 'amazon',
    payeeName: 'Amazon',
    notes: 'personal',
  },
  details: {
    kind: 'purchase' as const,
    orderId,
    items: [{ productName: 'Synthetic item', lineTotal: '$5.00' }],
  },
  replace: false,
});
beforeEach(async () => {
  await global.emptyDatabase()();
  clearUndo();
  await db.insertAccount({ id: 'checking', name: 'Checking' });
  await db.insertPayee({ id: 'amazon', name: 'Amazon' });
  for (const id of ['one', 'two']) {
    await db.insertTransaction({
      id,
      account: 'checking',
      date: '2026-12-01',
      amount: -500,
      payee: 'amazon',
      notes: 'personal',
    });
  }
  clearUndo();
});

test('applies one batch and only undoes it when it is the latest operation', async () => {
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [
        selection('one', 'order-one'),
        selection('two', 'order-two'),
      ],
    }),
  ).toEqual({ status: 'applied', count: 2 });
  expect((await db.getTransaction('one')).notes).toContain(
    '[Amazon Order: order-one]',
  );
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-undo'], {
      token,
    }),
  ).toEqual({ undone: true });
  expect((await db.getTransaction('one')).notes).toBe('personal');
  expect((await db.getTransaction('two')).notes).toBe('personal');
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-undo'], {
      token,
    }),
  ).toEqual({ undone: false });
});

test('rejects a stale or duplicate batch without writing any notes', async () => {
  const changed = selection('two', 'order-two');
  changed.snapshot.notes = 'stale';
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [selection('one', 'order-one'), changed],
    }),
  ).toEqual({ status: 'stale' });
  expect((await db.getTransaction('one')).notes).toBe('personal');
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [selection('one', 'same'), selection('two', 'same')],
    }),
  ).toEqual({ status: 'conflict' });
  expect((await db.getTransaction('two')).notes).toBe('personal');
});

test('rejects an oversized attachment batch without writing notes', async () => {
  const selections = Array.from({ length: 1001 }, (_, index) =>
    selection(`id-${index}`, `order-${index}`),
  );
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections,
    }),
  ).toEqual({ status: 'invalid' });
  expect((await db.getTransaction('one')).notes).toBe('personal');
});

test('discards all pending changes if a write fails', async () => {
  const update = db.updateTransaction;
  const spy = vi
    .spyOn(db, 'updateTransaction')
    .mockImplementation(async value => {
      if (value.id === 'two') throw new Error('Synthetic failure');
      return update(value);
    });
  try {
    await expect(
      runHandler(app.handlers['finance/amazon-attachments-apply'], {
        token,
        selections: [
          selection('one', 'order-one'),
          selection('two', 'order-two'),
        ],
      }),
    ).rejects.toThrow('Synthetic failure');
    expect((await db.getTransaction('one')).notes).toBe('personal');
    expect((await db.getTransaction('two')).notes).toBe('personal');
  } finally {
    spy.mockRestore();
  }
});

test('a failed Amazon batch preserves unrelated redo history', async () => {
  await runMutator(() =>
    withUndo(() => db.updateTransaction({ id: 'one', notes: 'earlier edit' })),
  );
  await runMutator(() => undo());
  const update = db.updateTransaction;
  const spy = vi
    .spyOn(db, 'updateTransaction')
    .mockImplementation(async value => {
      if (value.id === 'two') throw new Error('Synthetic failure');
      return update(value);
    });
  try {
    await expect(
      runHandler(app.handlers['finance/amazon-attachments-apply'], {
        token,
        selections: [
          selection('one', 'order-one'),
          selection('two', 'order-two'),
        ],
      }),
    ).rejects.toThrow('Synthetic failure');
  } finally {
    spy.mockRestore();
  }
  expect((await db.getTransaction('one')).notes).toBe('personal');
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('earlier edit');
});

test('does not undo a later unrelated operation', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token: 'other-batch-token-456',
    selections: [selection('two', 'order-two')],
  });
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-undo'], {
      token,
    }),
  ).toEqual({ undone: false });
  expect((await db.getTransaction('two')).notes).toContain('order-two');
});

test('refuses undo if a newer non-undoable notes edit was received', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() =>
    db.updateTransaction({ id: 'one', notes: 'newer personal edit' }),
  );
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-undo'], {
      token,
    }),
  ).toEqual({ undone: false });
  expect((await db.getTransaction('one')).notes).toBe('newer personal edit');
});

test('normal Undo skips stale Amazon history without overwriting notes or blocking earlier history', async () => {
  await runMutator(() =>
    withUndo(() => db.updateTransaction({ id: 'two', notes: 'earlier edit' })),
  );
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() =>
    db.updateTransaction({ id: 'one', notes: 'newer edit' }),
  );
  const send = vi.spyOn(connection, 'send');
  await runMutator(() => undo());
  expect((await db.getTransaction('one')).notes).toBe('newer edit');
  expect(send).toHaveBeenCalledWith('amazon-history-skipped', {
    direction: 'undo',
  });
  await runMutator(() => undo());
  expect((await db.getTransaction('two')).notes).toBe('personal');
  send.mockRestore();
});

test('skipping a stale Amazon Undo preserves later redo history', async () => {
  await runMutator(() =>
    withUndo(() => db.updateTransaction({ id: 'two', notes: 'earlier edit' })),
  );
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  const later = selection('two', 'order-two');
  later.snapshot.notes = 'earlier edit';
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token: 'later-batch-token-123',
    selections: [later],
  });
  await runMutator(() => undo());
  await runMutator(() =>
    db.updateTransaction({ id: 'one', notes: 'newer edit' }),
  );
  await runMutator(() => undo());
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('newer edit');
  expect((await db.getTransaction('two')).notes).toContain(
    '[Amazon Order: order-two]',
  );
});

test('normal Redo skips newer notes without overwriting them', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() => undo());
  await runMutator(() =>
    db.updateTransaction({ id: 'one', notes: 'newer edit' }),
  );
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('newer edit');
});

test('normal Redo skips an order attached elsewhere', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() => undo());
  await runMutator(() =>
    db.updateTransaction({
      id: 'two',
      notes: '[Amazon Order: order-one]\n- Item ($5.00)\n[/Amazon]',
    }),
  );
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('personal');
});

test('normal Undo and Redo restore an unchanged Amazon batch', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() => undo());
  expect((await db.getTransaction('one')).notes).toBe('personal');
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toContain(
    '[Amazon Order: order-one]',
  );
});

test.each(['undo', 'redo'] as const)(
  'a failed Amazon %s write can be retried without losing history',
  async direction => {
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [selection('one', 'order-one')],
    });
    if (direction === 'redo') await runMutator(() => undo());
    const sendMessages = vi
      .spyOn(sync, 'sendMessages')
      .mockRejectedValueOnce(new Error('Synthetic write failure'));
    const sendEvent = vi.spyOn(connection, 'send');
    const action = direction === 'undo' ? undo : redo;
    await expect(runMutator(() => action())).rejects.toThrow(
      'Synthetic write failure',
    );
    expect(sendEvent).toHaveBeenCalledWith('amazon-history-write-failed', {
      direction,
      retrySafe: true,
    });
    sendMessages.mockRestore();
    await runMutator(() => action());
    const notes = (await db.getTransaction('one')).notes;
    if (direction === 'undo') expect(notes).toBe('personal');
    else expect(notes).toContain('[Amazon Order: order-one]');
    sendEvent.mockRestore();
  },
);

test('an error after the Amazon undo write does not rewind the history cursor', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  const originalSendMessages = sync.sendMessages;
  const sendMessages = vi
    .spyOn(sync, 'sendMessages')
    .mockImplementationOnce(async messages => {
      await originalSendMessages(messages);
      throw new Error('Synthetic post-commit failure');
    });
  const sendEvent = vi.spyOn(connection, 'send');
  await expect(runMutator(() => undo())).rejects.toThrow(
    'Synthetic post-commit failure',
  );
  expect((await db.getTransaction('one')).notes).toBe('personal');
  expect(sendEvent).toHaveBeenCalledWith('amazon-history-write-failed', {
    direction: 'undo',
    retrySafe: false,
  });
  sendMessages.mockRestore();
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toContain(
    '[Amazon Order: order-one]',
  );
  sendEvent.mockRestore();
});

test.each([
  ['amount', { amount: -600 }],
  ['date', { date: '2026-12-02' }],
  ['account', { account: 'other' }],
  ['payee', { payee: null }],
])(
  'normal Redo refuses an Amazon batch if the %s changed',
  async (_field, change) => {
    await db.insertAccount({ id: 'other', name: 'Other' });
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [
        selection('one', 'order-one'),
        selection('two', 'order-two'),
      ],
    });
    await runMutator(() => undo());
    await runMutator(() => db.updateTransaction({ id: 'two', ...change }));
    await runMutator(() => redo());
    expect((await db.getTransaction('one')).notes).toBe('personal');
    expect((await db.getTransaction('two')).notes).toBe('personal');
  },
);

test('normal Redo skips a batch when the payee name changed', async () => {
  await runHandler(app.handlers['finance/amazon-attachments-apply'], {
    token,
    selections: [selection('one', 'order-one')],
  });
  await runMutator(() => undo());
  await runMutator(() => db.updatePayee({ id: 'amazon', name: 'Changed' }));
  const send = vi.spyOn(connection, 'send');
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('personal');
  expect(send).toHaveBeenCalledWith('amazon-history-skipped', {
    direction: 'redo',
  });
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('personal');
  send.mockRestore();
});

test('rejects a replacement that changes the attached order identity', async () => {
  const notes = '[Amazon Order: old-order]\n- Old product ($5.00)\n[/Amazon]';
  await runMutator(() => db.updateTransaction({ id: 'one', notes }));
  const replacement = selection('one', 'different-order');
  replacement.snapshot.notes = notes;
  replacement.replace = true;
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [replacement],
    }),
  ).toEqual({ status: 'conflict' });
  expect((await db.getTransaction('one')).notes).toBe(notes);
});

test('rejects an order attached in another account and a changed payee name', async () => {
  await db.insertAccount({ id: 'other', name: 'Other' });
  await db.insertTransaction({
    id: 'elsewhere',
    account: 'other',
    date: '2026-12-01',
    amount: -500,
    payee: 'amazon',
    notes: '[Amazon Order: order-one]\n- Item ($5.00)\n[/Amazon]',
  });
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [selection('one', 'order-one')],
    }),
  ).toEqual({ status: 'conflict' });
  await db.updatePayee({ id: 'amazon', name: 'Different merchant' });
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [selection('one', 'unattached')],
    }),
  ).toEqual({ status: 'stale' });
  expect((await db.getTransaction('one')).notes).toBe('personal');
});

test.each([
  ']',
  '',
  ')',
  '] See also 112-0000000-0000002',
  ') See also 112-0000000-0000002',
])(
  'rejects an order whose malformed wrapped marker belongs to another account: %s',
  async suffix => {
    const orderId = '112-0000000-0000001';
    const notes = `[Amazon Order:\n${orderId}${suffix}\n- Synthetic item\n[/Amazon]`;
    await db.insertAccount({ id: 'other-wrapped', name: 'Other' });
    await db.insertTransaction({
      id: 'wrapped-owner',
      account: 'other-wrapped',
      date: '2026-12-01',
      amount: -500,
      payee: 'amazon',
      notes,
    });
    expect(
      await runHandler(app.handlers['finance/amazon-attachments-apply'], {
        token,
        selections: [selection('one', orderId)],
      }),
    ).toEqual({ status: 'conflict' });
    expect((await db.getTransaction('one')).notes).toBe('personal');
    expect((await db.getTransaction('wrapped-owner')).notes).toBe(notes);
  },
);

test.each([']', ''])(
  'does not treat a separate order mentioned after a marker as its owner: %s',
  async closing => {
    const notes = `[Amazon Order: 112-0000000-0000002${closing} See also 112-0000000-0000001\n[/Amazon]`;
    await db.insertAccount({ id: 'other-mentioned', name: 'Other' });
    await db.insertTransaction({
      id: 'mentioned-owner',
      account: 'other-mentioned',
      date: '2026-12-01',
      amount: -500,
      payee: 'amazon',
      notes,
    });
    expect(
      await runHandler(app.handlers['finance/amazon-attachments-apply'], {
        token,
        selections: [selection('one', '112-0000000-0000001')],
      }),
    ).toEqual({ status: 'applied', count: 1 });
    expect((await db.getTransaction('mentioned-owner')).notes).toBe(notes);
  },
);

test('rejects duplicate refund identity in one batch', async () => {
  await runMutator(async () => {
    await db.updateTransaction({ id: 'one', amount: 500 });
    await db.updateTransaction({ id: 'two', amount: 500 });
  });
  const refund = (id: string) => ({
    snapshot: { ...selection(id, 'order').snapshot, amount: 500 },
    details: {
      kind: 'refund' as const,
      orderId: 'order',
      refundAmount: '$5.00',
      originalItems: ['Item'],
      identity: { date: '2026-12-01', currency: 'USD', amount: 500 },
    },
    replace: false,
  });
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [refund('one'), refund('two')],
    }),
  ).toEqual({ status: 'conflict' });
  expect((await db.getTransaction('one')).notes).toBe('personal');
});

test('prevents a refund being attached to another account across reviews and redo', async () => {
  await db.insertAccount({ id: 'other', name: 'Other' });
  await runMutator(async () => {
    await db.updateTransaction({ id: 'one', amount: 500 });
    await db.updateTransaction({ id: 'two', amount: 500, account: 'other' });
  });
  const refund = (id: string, account: string) => ({
    snapshot: { ...selection(id, 'order').snapshot, amount: 500, account },
    details: {
      kind: 'refund' as const,
      orderId: 'order',
      refundAmount: '$5.00',
      originalItems: ['Item'],
      identity: { date: '2026-12-01', currency: 'USD', amount: 500 },
    },
    replace: false,
  });
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [refund('one', 'checking')],
    }),
  ).toEqual({ status: 'applied', count: 1 });
  expect((await db.getTransaction('one')).notes).toContain(
    'Refund date: 2026-12-01\nRefund amount: USD 5.00',
  );
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token: 'another-batch-token',
      selections: [refund('two', 'other')],
    }),
  ).toEqual({ status: 'conflict' });
  await runMutator(() => undo());
  await runMutator(() =>
    db.updateTransaction({
      id: 'two',
      notes:
        '[Amazon Refund: order]\nRefund date: 2026-12-01\nRefund amount: USD 5.00\n[/Amazon]',
    }),
  );
  await runMutator(() => redo());
  expect((await db.getTransaction('one')).notes).toBe('personal');
});

test('allows distinct refund dates for one order, but blocks legacy unknown identities', async () => {
  await runMutator(async () => {
    await db.updateTransaction({ id: 'one', amount: 500 });
    await db.updateTransaction({
      id: 'two',
      amount: 500,
      notes:
        '[Amazon Refund: order]\nRefund date: 2026-12-02\nRefund amount: USD 5.00\n[/Amazon]',
    });
  });
  const refund = {
    snapshot: { ...selection('one', 'order').snapshot, amount: 500 },
    details: {
      kind: 'refund' as const,
      orderId: 'order',
      refundAmount: '$5.00',
      originalItems: ['Item'],
      identity: { date: '2026-12-01', currency: 'USD', amount: 500 },
    },
    replace: false,
  };
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [refund],
    }),
  ).toEqual({ status: 'applied', count: 1 });
  await runMutator(() => undo());
  await runMutator(() =>
    db.updateTransaction({
      id: 'two',
      notes: '[Amazon Refund: order]\nRefund amount: $5.00\n[/Amazon]',
    }),
  );
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [refund],
    }),
  ).toEqual({ status: 'conflict' });
});

test('does not replace an attached refund with a different refund from the same order', async () => {
  const notes =
    '[Amazon Refund: order]\nRefund date: 2026-12-02\nRefund amount: USD 5.00\n[/Amazon]';
  await runMutator(() =>
    db.updateTransaction({ id: 'one', amount: 500, notes }),
  );
  const refund = {
    snapshot: { ...selection('one', 'order').snapshot, amount: 500, notes },
    details: {
      kind: 'refund' as const,
      orderId: 'order',
      refundAmount: '$5.00',
      originalItems: ['Item'],
      identity: { date: '2026-12-01', currency: 'USD', amount: 500 },
    },
    replace: true,
  };
  expect(
    await runHandler(app.handlers['finance/amazon-attachments-apply'], {
      token,
      selections: [refund],
    }),
  ).toEqual({ status: 'conflict' });
  expect((await db.getTransaction('one')).notes).toBe(notes);
});
