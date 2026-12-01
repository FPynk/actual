BEGIN TRANSACTION;

CREATE TABLE IF NOT EXISTS amazon_evidence(
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  tombstone INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS amazon_evidence_links(
  id TEXT PRIMARY KEY,
  evidence_id TEXT NOT NULL DEFAULT '',
  transaction_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  tombstone INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_amazon_evidence_links_evidence
  ON amazon_evidence_links(evidence_id, tombstone);
CREATE INDEX IF NOT EXISTS idx_amazon_evidence_links_transaction
  ON amazon_evidence_links(transaction_id, tombstone);

COMMIT;
