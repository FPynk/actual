import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Timestamp } from '@actual-app/crdt';
import { vi } from 'vitest';

import * as sqlite from '#platform/server/sqlite';
import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { runMutator } from '#server/mutators';
import * as prefs from '#server/prefs';
import { applyMessages, deserializeValue, setSyncingMode } from '#server/sync';
import { clearUndo, undo } from '#server/undo';
import { updateVersion } from '#server/update';
import type {
  AmazonEvidenceDraft,
  AmazonEvidenceEntry,
} from '#shared/finance/amazon-evidence';
import { q } from '#shared/query';

import { app } from './app';

const expectedBudgetId = 'test';
const accountId = 'checking';
const transactionId = 'check-1';
const transactionDate = '2026-08-10';
const handlers = app.handlers;
let temporaryDataDirectory: string;

function shipment(
  overrides: Partial<AmazonEvidenceDraft> = {},
): AmazonEvidenceDraft {
  return {
    sourceKind: 'email',
    sourceKey: 'shipment:1',
    marketplace: 'amazon.com',
    orderId: '123-1234567-1234567',
    shipmentId: 'shipment-1',
    eventKind: 'shipment',
    messageDate: '2026-08-10T23:14:30-05:00',
    orderDate: null,
    shipDate: null,
    refundDate: null,
    currency: 'USD',
    chargeAmount: -2999,
    amountBasis: 'shipment',
    scopeCompleteness: 'partial',
    products: [
      {
        id: 'line-1',
        title: 'Novel',
        quantity: 2,
        unitAmount: 1000,
        extendedAmount: 2000,
        detailLevel: 'itemized',
      },
    ],
    warnings: [],
    sourceFingerprints: ['1'.repeat(64)],
    ...overrides,
  };
}

beforeEach(async () => {
  temporaryDataDirectory = mkdtempSync(
    join(tmpdir(), 'actual-amazon-evidence-'),
  );
  vi.stubEnv('ACTUAL_DATA_DIR', temporaryDataDirectory);
  await global.emptyDatabase()();
  await prefs.loadPrefs();
  clearUndo();
  await db.insertAccount({ id: accountId, name: 'Checking' });
  await db.insertTransaction({
    id: transactionId,
    account: accountId,
    date: transactionDate,
    amount: -2999,
    imported_payee: 'AMZN MKTP',
    notes: 'Keep this note',
  });
});

afterEach(() => {
  setSyncingMode('disabled');
  vi.unstubAllEnvs();
  rmdirSync(temporaryDataDirectory);
});

function databaseSnapshot() {
  const database = db.getDatabase();
  if (!database) throw new Error('Expected a test database');
  return sqlite.exportDatabase(database);
}

async function save(...drafts: AmazonEvidenceDraft[]) {
  const result = await handlers['finance/amazon/import-evidence']({
    expectedBudgetId,
    drafts,
  });
  if (result.status !== 'ok') throw new Error('Expected import results');
  return result.results;
}

async function entries() {
  const result = await handlers['finance/amazon/list-evidence']({
    expectedBudgetId,
  });
  if (result.status !== 'ok') throw new Error('Expected a list');
  return result.entries;
}

async function entry(id?: string) {
  const existing = (await entries()).find(row => !id || row.evidence.id === id);
  if (!existing) throw new Error('Expected a stored record');
  return existing;
}

function guard(row: AmazonEvidenceEntry) {
  return {
    expectedBudgetId,
    id: row.evidence.id,
    expectedSourceFingerprint: row.evidence.fingerprint,
    expectedLinkFingerprint: row.link.fingerprint,
  };
}

async function candidates(row: AmazonEvidenceEntry) {
  const result = await handlers['finance/amazon/match-evidence']({
    ...guard(row),
    scope: { startDate: '2026-08-01', endDate: '2026-09-30' },
  });
  if (result.status !== 'ok') throw new Error('Expected candidates');
  return result.candidates;
}

async function linkRequest(row: AmazonEvidenceEntry, targetId = transactionId) {
  const candidate = (await candidates(row)).find(
    match => match.transactionId === targetId,
  );
  if (!candidate) throw new Error('Expected a selectable target');
  return {
    ...guard(row),
    transactionId: targetId,
    expectedTargetFingerprint: candidate.fingerprint,
  };
}

test('stores incomplete normalized evidence and keeps it after restoring the SQLite snapshot', async () => {
  const original = shipment({
    orderId: null,
    shipmentId: null,
    messageDate: null,
    currency: null,
    chargeAmount: null,
    amountBasis: 'unknown',
    scopeCompleteness: 'unknown',
    warnings: ['unresolved-order-id'],
  });
  const unsafeExtraFields = { ...original, rawEmail: 'unretained raw body' };
  await expect(save(unsafeExtraFields)).resolves.toMatchObject([
    { status: 'saved' },
  ]);
  const saved = await entry();
  const query = await aqlQuery(q('amazon_evidence').select(['id', 'payload']));
  expect(query.data).toEqual([
    { id: saved.evidence.id, payload: expect.any(String) },
  ]);
  expect(JSON.stringify(query.data)).not.toContain('unretained raw body');
  const snapshot = await databaseSnapshot();
  db.closeDatabase();
  db.setDatabase(await sqlite.openDatabase(snapshot));
  await expect(entry()).resolves.toMatchObject({
    evidence: {
      ...original,
      revision: 1,
      fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
    link: { status: 'unlinked' },
  });
});

test('does not deduplicate distinct same-price events or different import profiles', async () => {
  await expect(save(shipment(), shipment())).resolves.toMatchObject([
    { status: 'saved' },
    { status: 'duplicate' },
  ]);
  await expect(
    save(
      shipment({
        sourceKey: 'shipment:2',
        shipmentId: 'shipment-2',
        sourceFingerprints: ['2'.repeat(64)],
      }),
      shipment({
        sourceKey: 'delivery:2',
        shipmentId: 'shipment-2',
        eventKind: 'delivery',
        chargeAmount: null,
        amountBasis: 'unknown',
        sourceFingerprints: ['3'.repeat(64)],
      }),
    ),
  ).resolves.toMatchObject([{ status: 'saved' }, { status: 'saved' }]);
  await handlers['finance/amazon/import-evidence']({
    expectedBudgetId,
    importProfile: 'Second Amazon',
    drafts: [shipment()],
  });
  const all = await entries();
  expect(all).toHaveLength(4);
  expect(all.map(row => row.evidence.eventKind).sort()).toEqual([
    'delivery',
    'shipment',
    'shipment',
    'shipment',
  ]);
  expect(
    all.find(row => row.evidence.eventKind === 'shipment')?.evidence
      .messageDate,
  ).toBe('2026-08-10T23:14:30-05:00');
});

test('a changed source requires confirmation and makes its old link need review', async () => {
  await save(shipment());
  let current = await entry();
  await handlers['finance/amazon/link-evidence'](await linkRequest(current));
  current = await entry();
  const revised = shipment({ warnings: ['new-source-warning'] });
  const [conflict] = await save(revised);
  if (conflict?.status !== 'conflict') throw new Error('Expected a conflict');
  expect(conflict.evidence.fingerprint).toBe(current.evidence.fingerprint);
  const replacement = {
    ...guard(current),
    expectedIncomingFingerprint: conflict.incomingFingerprint,
  };
  await expect(
    handlers['finance/amazon/import-evidence']({
      expectedBudgetId,
      drafts: [revised],
      replace: [{ ...replacement, expectedLinkFingerprint: null }],
    }),
  ).resolves.toEqual({ status: 'stale' });
  await expect(
    handlers['finance/amazon/import-evidence']({
      expectedBudgetId,
      drafts: [revised],
      replace: [replacement],
    }),
  ).resolves.toMatchObject({
    status: 'ok',
    results: [{ status: 'saved', evidence: { revision: 2 } }],
  });
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'needs-review' },
  });
  await expect(
    handlers['finance/amazon/delete-evidence'](guard(current)),
  ).resolves.toEqual({ status: 'stale' });
});

test('checks budget, source, link and the material transaction fingerprint', async () => {
  await expect(
    handlers['finance/amazon/import-evidence']({
      expectedBudgetId: 'another-budget',
      drafts: [shipment()],
    }),
  ).resolves.toEqual({ status: 'stale' });
  await expect(
    handlers['finance/amazon/list-evidence']({
      expectedBudgetId: 'another-budget',
    }),
  ).resolves.toEqual({ status: 'stale' });
  await save(shipment());
  const pending = await linkRequest(await entry());
  await expect(
    handlers['finance/amazon/link-evidence']({
      ...pending,
      expectedBudgetId: 'another-budget',
    }),
  ).resolves.toEqual({ status: 'stale' });
  await db.updateTransaction({ id: transactionId, date: '2026-08-11' });
  await expect(
    handlers['finance/amazon/link-evidence'](pending),
  ).resolves.toEqual({
    status: 'stale',
  });
  const next = await linkRequest(await entry());
  const original = await db.getTransaction(transactionId);
  await expect(handlers['finance/amazon/link-evidence'](next)).resolves.toEqual(
    {
      status: 'linked',
    },
  );
  await expect(db.getTransaction(transactionId)).resolves.toEqual(original);
  await expect(handlers['finance/amazon/link-evidence'](next)).resolves.toEqual(
    {
      status: 'stale',
    },
  );
  await db.updateTransaction({
    id: transactionId,
    notes: 'Unrelated note edit',
  });
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'confirmed' },
  });
  await db.updateTransaction({
    id: transactionId,
    imported_payee: 'Different payee',
  });
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'needs-review' },
  });
});

test('does not offer or accept an incompatible direction or known currency', async () => {
  await save(shipment());
  const pending = await linkRequest(await entry());
  await db.updateTransaction({ id: transactionId, amount: 2999 });
  await expect(candidates(await entry())).resolves.toEqual([]);
  await expect(
    handlers['finance/amazon/link-evidence'](pending),
  ).resolves.toMatchObject({
    status: 'ineligible',
  });
  await db.updateTransaction({ id: transactionId, amount: -2999 });
  await save(shipment({ sourceKey: 'canadian-order', currency: 'CAD' }));
  const canadian = (await entries()).find(
    row => row.evidence.currency === 'CAD',
  );
  if (!canadian) throw new Error('Expected Canadian evidence');
  await expect(candidates(canadian)).resolves.toEqual([]);
  await expect(
    handlers['finance/amazon/link-evidence']({
      ...pending,
      ...guard(canadian),
    }),
  ).resolves.toMatchObject({ status: 'ineligible' });
});

test('browses without a confident match when amount is missing and requires acknowledgment to link', async () => {
  await save(shipment({ chargeAmount: null, amountBasis: 'unknown' }));
  const row = await entry();
  const result = await handlers['finance/amazon/match-evidence']({
    ...guard(row),
  });
  expect(result).toMatchObject({
    status: 'ok',
    candidates: [
      {
        transactionId,
        confidence: 'manual',
        reasons: expect.arrayContaining(['missing-amount']),
      },
    ],
  });
  const request = await linkRequest(row);
  await expect(
    handlers['finance/amazon/link-evidence'](request),
  ).resolves.toMatchObject({
    status: 'ineligible',
  });
  await expect(
    handlers['finance/amazon/link-evidence']({
      ...request,
      acknowledgeMissingAmount: true,
    }),
  ).resolves.toEqual({ status: 'linked' });
  await expect(entry()).resolves.toMatchObject({
    evidence: { chargeAmount: null, scopeCompleteness: 'partial' },
    link: {
      status: 'confirmed',
      confirmations: [{ acknowledgedMissingAmount: true }],
    },
  });
});

test('unlink and delete are undoable, without restoring a deleted target transaction', async () => {
  await save(shipment());
  const link = await linkRequest(await entry());
  await runMutator(() => handlers['finance/amazon/link-evidence'](link));
  const linked = await entry();
  await expect(
    runMutator(() => handlers['finance/amazon/unlink-evidence'](guard(linked))),
  ).resolves.toEqual({ status: 'unlinked' });
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'unlinked' },
  });
  await runMutator(undo);
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'confirmed' },
  });
  await expect(
    runMutator(() => handlers['finance/amazon/delete-evidence'](guard(linked))),
  ).resolves.toEqual({ status: 'deleted' });
  await expect(entries()).resolves.toEqual([]);
  await runMutator(undo);
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'confirmed' },
  });
  await db.deleteTransaction({ id: transactionId });
  await expect(entry()).resolves.toMatchObject({
    link: { status: 'needs-review' },
  });
});

test('replays native evidence and link changes into a second migrated database', async () => {
  const baseline = await databaseSnapshot();
  setSyncingMode('offline');
  await save(shipment());
  await handlers['finance/amazon/link-evidence'](
    await linkRequest(await entry()),
  );
  const source = await entries();
  const changes = await amazonSyncChanges();
  expect(changes.length).toBeGreaterThan(0);
  db.closeDatabase();
  db.setDatabase(await sqlite.openDatabase(baseline));
  await db.loadClock();
  await expect(entries()).resolves.toEqual([]);
  await applyMessages(changes);
  await expect(entries()).resolves.toEqual(source);
  expect(source[0]?.link.status).toBe('confirmed');
});

async function amazonSyncChanges() {
  const rows = await db.all<
    Omit<db.DbCrdtMessage, 'value'> & { value: string }
  >(
    "SELECT * FROM messages_crdt WHERE dataset IN ('amazon_evidence', 'amazon_evidence_links')",
  );
  return rows.map(({ timestamp, value, ...change }) => {
    const parsed = Timestamp.parse(timestamp);
    if (!parsed) throw new Error('Expected a native sync timestamp');
    return { ...change, timestamp: parsed, value: deserializeValue(value) };
  });
}

test('conflicting confirmations from two native replicas remain visible for review', async () => {
  const otherTransactionId = 'other-check';
  await db.insertTransaction({
    id: otherTransactionId,
    account: accountId,
    date: transactionDate,
    amount: -2999,
    imported_payee: 'AMZN MKTP',
  });
  await save(shipment());
  const unlinked = await entry();
  const baseline = await databaseSnapshot();
  setSyncingMode('offline');
  await handlers['finance/amazon/link-evidence'](await linkRequest(unlinked));
  const firstReplicaMessages = await amazonSyncChanges();
  db.closeDatabase();
  db.setDatabase(await sqlite.openDatabase(baseline));
  await db.loadClock();
  const secondReplicaClock = vi
    .spyOn(Date, 'now')
    .mockReturnValue(Date.now() + 1000);
  try {
    await handlers['finance/amazon/link-evidence'](
      await linkRequest(unlinked, otherTransactionId),
    );
  } finally {
    secondReplicaClock.mockRestore();
  }
  await applyMessages(firstReplicaMessages);
  const merged = await entry();
  expect(merged.link.status).toBe('conflict');
  expect(
    merged.link.confirmations.map(link => link.transactionId).sort(),
  ).toEqual([transactionId, otherTransactionId]);
  await expect(
    handlers['finance/amazon/link-evidence'](await linkRequest(merged)),
  ).resolves.toEqual({ status: 'linked' });
  expect((await entry()).link.status).toBe('confirmed');
});

test('the additive migration leaves legacy Amazon metadata and ledger rows untouched', async () => {
  await handlers['finance/amazon/save-decision']({
    candidateKey: 'amazon:old-candidate',
    decision: 'deferred',
  });
  const legacy = await handlers['finance/amazon/get-decisions']();
  expect(legacy).toHaveLength(1);
  const ledgerBefore = await db.getTransaction(transactionId);
  db.execQuery('DROP TABLE amazon_evidence_links; DROP TABLE amazon_evidence;');
  await db.run('DELETE FROM __migrations__ WHERE id = ?', [1780606215003]);
  await updateVersion();
  await expect(entries()).resolves.toEqual([]);
  await expect(handlers['finance/amazon/get-decisions']()).resolves.toEqual(
    legacy,
  );
  await expect(db.getTransaction(transactionId)).resolves.toEqual(ledgerBefore);
  await expect(save(shipment())).resolves.toMatchObject([{ status: 'saved' }]);
});
