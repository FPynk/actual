# Amazon email ingestion and categorization implementation plan

> For agentic workers: use `superpowers:subagent-driven-development` or `superpowers:executing-plans` when implementation is requested. Track execution using the checkboxes below.

Status: proposed design and implementation plan; no product changes authorized by this document alone. Prepared 2026-11-30. Companion plan: [Amazon export pipeline](2026-11-30-amazon-export-pipeline.md).

**Goal:** Let the user drop multiple real Amazon emails into Actual, retain whatever purchase information is present, explicitly associate it with existing transactions, and use that information when running Auto-categorize.

**Architecture:** Both inputs produce the same normalized Amazon evidence and confirmed transaction links. Parsing and matching run locally. The existing configured AI service receives bounded product evidence only after the user requests categorization and accepts its disclosure.

**Tech stack:** Existing TypeScript/React/native Actual backend, SQLite/CRDT, existing email decoding helpers, existing categorization gateway. No second application, mailbox connector, OCR, or LLM email parser.

**Spec:** Sections 2–7 of this document are the proposed design; section 8 is its execution plan.

## Global constraints and review focus

Keep one Actual app/URL; manual file import; local parsing; explicit link and category confirmation; current category allow-list and Undo; no automatic bank-transaction creation. Raw user emails/exports stay out of committed fixtures and AI payloads. Test amountless delivery emails, repeated identical products, equal-priced shipments, multi-charge orders, and edited evidence after preview in E1–E4 and X1–X3. Existing runtime/versions apply; no new dependencies unless existing decoders demonstrably cannot handle a supplied input.

**For execution agents:** Read both plans, especially the shared contract below; use the project's execution workflow and focused regression tests. This is planning work, not a claim that these features exist.

## 1. Evidence inspected

- The user's local `rawplaintext.eml` is a multipart, quoted-printable delivery notification. It has an order number, a full Date header, a subject describing one safety-equipment item, and shipment references in URLs. It has no purchase amount. The current parser was executed on that file and returned `Amazon email is missing its date or total.` Do not commit the original email or its personal headers/URLs; use a synthetic fixture with the same structure.
- Current parsing requires exactly one order ID, derives event kind from the subject, falls back to the Date header, and rejects absent monetary totals: [amazon.ts](../../../packages/loot-core/src/shared/finance/amazon.ts#L227). It collapses ordinary emails into a single item rather than recovering a detailed basket.
- Current matching uses exact amount, same budget currency, a 14-day window, and conservative ambiguity handling: [amazon.ts](../../../packages/loot-core/src/shared/finance/amazon.ts#L525).
- Current upload accepts one JSON or EML file: [AmazonImportReviewModal.tsx](../../../packages/desktop-client/src/components/modals/AmazonImportReviewModal.tsx#L101).
- Amazon metadata currently uses `metadata.json`; the preference synchronization whitelist contains `budgetName`, not `finance`: [prefs.ts](../../../packages/loot-core/src/server/prefs.ts#L49). Do not assume existing Amazon metadata is synchronized across devices.
- AI preview currently collects linked receipts, not Amazon orders: [AutoCategorizeModal.tsx](../../../packages/desktop-client/src/components/modals/AutoCategorizeModal.tsx#L294). Apply re-reads receipt evidence: [categorization.ts](../../../packages/loot-core/src/server/finance/categorization.ts#L140). The new Amazon evidence connection is required work.

## 2. Approaches and recommendation

1. Only accept priced emails: small change but rejects the supplied real example and fails the user's goal.
2. Accept incomplete evidence, offer manual linking, and enrich from other emails/exports: recommended. Missing facts stay missing; the user can still use the available product description.
3. Fetch Amazon pages or connect the mailbox automatically: extra credentials, moving page formats, and configuration; outside this plan.

Do not loosen into matching without a known amount. An amount-only suggestion is possible only when a trustworthy total actually exists. The order number is a join key between Amazon records, not a bank charge identifier established by available evidence.

## 3. User workflow

Open the existing Amazon review from an account, then drop/select multiple `.eml` files (also accept Yahoo raw `.txt` only if recognizable email headers/MIME structure are present). No manual renaming needed. Initial limits: 100 files, 10 MiB/file, 50 MiB/batch; queue sequentially with per-file results and cancel. Cancellation stops further files; already confirmed imports remain and the UI reports them.

Show an import summary: parsed, duplicate, incomplete, conflicting, rejected, cancelled. Preview normalized facts before Save imported purchases. Saving evidence does not categorize, split, add, or edit ledger transactions.

Each purchase shows available product descriptions, order/shipment references, amount/currency when known, date with its meaning, and missing information. Actions: review suggestions, Search transactions, Link selected transaction, Unlink, Delete imported evidence. A manual link explicitly says when amount/date cannot be verified. Multiple related emails can be imported together or later.

Then select transactions normally and run Auto-categorize. The review displays that Amazon details were used and the specific product evidence. Category application and Undo remain explicit through the existing categorization workflow.

## 4. Email extraction

- Reuse/test MIME extraction, quoted-printable/base64 decoding, charset handling, HTML entity decoding and script/style stripping. Never load remote images or visit email URLs. Attachments are ignored and reported.
- Parse order IDs from visible message content; multiple IDs stay a needs-review record rather than selecting the first. Normalize bidi controls in identifiers. Ignore identifiers found only in quoted forwarded chains unless their boundary is understood.
- Parse delivery/shipment/order/refund event kind independently from financial direction. A delivery event does not create a second charge.
- Date header is `messageDate`; retain its timezone and original timestamp. Extract `orderDate`, `shipDate`, `refundDate` only from appropriate labels. Delivery day is never silently relabelled purchase day. Relative text such as today is interpreted only with a reliable message timestamp and remains event-date evidence.
- Capture a short subject summary such as Safety Equipment, marked `detailLevel: summary`; never pretend it is a specific product title or quantity-priced line item. Parse explicit product names if present. A summary can inform AI after a confirmed link but confidence must reflect its vagueness.
- Monetary values require a labelled role (order total, shipment total, charged amount, refund amount). Ignore points/savings/ads. Preserve null for absent currency/total. Ambiguous currency symbols require marketplace/user clarification; do not default every dollar symbol to USD.
- Extract recognized shipment references locally from URL parameters without fetching URLs. Keep only the identifier, not tracking URLs or their tokens. Repeated IDs across plain/HTML parts are one observation.
- Refund and shipment emails can enrich existing order evidence. Conflicting totals create alternatives for review, not overwrite. Old and new files retain provenance fingerprints.

## 5. Shared contract: owned by this plan; required by both pipelines

Implement this shared foundation once. Export parsing can proceed in parallel against these interfaces, but must not independently modify the foundation or AI contracts.

New module `packages/loot-core/src/shared/finance/amazon-evidence.ts` owns:

- `AmazonEvidence`: `id`, `sourceKind` (email/export), `sourceKey`, `revision`, `fingerprint`, `marketplace`, `orderId`, `shipmentId`, `eventKind`, `messageDate`, `orderDate`, `shipDate`, `refundDate`, nullable `currency`, nullable signed `chargeAmount`, `amountBasis` (explicit-charge/shipment/order/derived/unknown), `scopeCompleteness` (complete/partial/unknown), `products[]` (stable local occurrence ID, title, nullable quantity, nullable unitAmount, nullable extendedAmount, detailLevel), `warnings[]`, `sourceFingerprints[]`, tombstone. Money fields are integer currency minor units; quantity multiplication is performed once only, with the amount's unit/extended meaning preserved. Store only normalized allow-listed data; no raw headers, body, address, email identity, full payment instruments or tracking URL.
- `AmazonEvidenceDraft` is the same normalized business data without generated persistence/revision fields. `AmazonImportResult` contains drafts and per-file/row errors, duplicates and warnings. Both parsers return this type; neither fabricates a legacy `AmazonOrder` with zero-filled unknown totals.
- `parseAmazonEmailEvidence(contents: string): AmazonImportResult`; export companion owns `parseAmazonExportFiles(files: Array<{name: string; contents: string; snapshotId: string}>, options: {signal?: AbortSignal; onProgress?: (progress: {fileIndex: number; rowsParsed: number}) => void}): Promise<AmazonImportResult>`. Snapshot IDs are local import provenance, not sent to AI. Parsing orchestration yields between bounded input chunks and checks cancellation; synchronous helpers operate on bounded chunks only.
- `suggestAmazonEvidenceMatches(evidence, transactions, scope): AmazonEvidenceMatch[]` includes reasons, confidence and flags; it never writes links.
- Backend methods `finance/amazon/import-evidence`, `finance/amazon/list-evidence`, `finance/amazon/link-evidence`, `finance/amazon/unlink-evidence`, `finance/amazon/delete-evidence`, `finance/amazon/get-categorization-evidence`. All commands validate expected budget identity; writes validate current record/link/transaction fingerprints and the current eligible target.

Persist normalized records in a native `amazon_evidence` table (bounded JSON payload plus source key, revision and tombstone) and links in `amazon_evidence_links` (record ID, transaction ID, confirmed allocation scope, expected source revision, transaction snapshot fingerprint, tombstone). Register both with native schema, DB types, sync and backup following receipts. Use native insert/update/delete helpers; migration is additive and versioned. Source identity includes a user-chosen import profile for multiple Amazon accounts; never infer account identity from retained email addresses. Default profile is Personal Amazon; choose it once per batch.

Link cardinality: multiple evidence records may enrich one transaction. One independently identified shipment/refund/charge record links to one transaction. An order spanning several bank charges needs proven shipment scopes or explicit user-selected item subsets represented as separate records; do not copy the entire basket into every charge. Same-price shipments are not the same shipment.

An email summary starts with unknown scope completeness. Only explicit full itemization plus reconciled scope can be complete; manual linking by itself cannot upgrade completeness. Individual product occurrence IDs make subset selection stable; unresolved source overlap blocks those products from AI evidence until reviewed.

Monetary convention: `chargeAmount` is negative for a purchase and positive for a refund. Product `unitAmount` and `extendedAmount` are nonnegative magnitudes in currency minor units; `extendedAmount` is merchandise value after quantity multiplication and validated merchandise discounts, excluding tax/shipping. Unknown adjustment basis leaves it null even if a raw reported total exists locally. Do not use gross and net fields interchangeably for dominance. Refund product facts describe the returned item; direction comes from the payment evidence. Test quantity=2 where confusing unit and extended values changes the dominant category.

Source provenance stores `snapshotId`, selected part-content hashes and snapshot coverage (complete/partial/unknown) separately from transaction `scopeCompleteness`. Filename numbering cannot establish completeness. Derived source keys retain occurrence ordinals within an explicitly grouped snapshot. A repeated partial file remains recognizable without pretending it is a complete later export.

Deduplication: source-content fingerprint makes unchanged reimport a no-op; order ID alone cannot deduplicate events. Preserve separate sources, merge display/evidence by confirmed scope, and prefer detailed verified export products over vague email summaries. Do not double-count products present in both. Conflict requires user choice and increments revision. Product equality alone never erases repeated purchases. Imported source keys identify occurrences, not random IDs on every run.

Existing `amazonOrders`/review decisions remain readable. Do not copy them automatically into the new store without provenance. Offer an explicit one-time conversion preview of saved legacy purchases; no ledger apply is triggered. Existing optional Amazon notes/splits use their original exact balanced apply path; weak evidence cannot enter it.

Shared retention: survive restart, native backup/restore and sync; verify rather than infer this from table existence. Delete/unlink invalidates AI previews. New evidence is not appended to transaction notes automatically.

## 6. Match policy

1. Priced evidence: prioritize same account scope, known same currency and direction, exact minor-unit amount, Amazon merchant, and relevant date within 14 days. One clear candidate is suggested, never auto-linked.
2. Exact amount with missing/unreliable date: allow an Amount matches suggestion only among Amazon-like transactions in a user-selected date range (default last 90 days); user must confirm. Multiple equal amounts remain ambiguous. Search can change dates/accounts explicitly. No automatic matching across all ledger history.
3. No amount (the supplied email): show nearby Amazon transactions by event date as browsing assistance only. No ranked confident match or preselected target. User can choose an existing transaction and acknowledge the missing amount, or wait for another source for the same order.
4. User-entered amount/currency is an explicit correction with provenance; keep the source observation separate. No broad amount tolerance, FX conversion, or inference from order number.
5. Block deleted/start-balance/transfer/split targets for this first version; preserve the existing categorization eligibility rules for reconciled/off-budget transactions. A previously linked target that becomes ineligible or materially changes is marked needs re-review and excluded from AI evidence until reconfirmed. Category-only updates do not break a link; amount/account/date/direction/payee changes do.

## 7. Shared AI evidence path

Add an optional `amazon` provider field, distinct from receipt OCR, containing only selected product titles, quantities, known item amounts/currency, detail level and a completeness flag. Max 20 products, 4,000 code points across titles, 8 KiB serialized per transaction. Apply a combined 8 KiB cap when receipt and Amazon evidence coexist, with deterministic product-first allocation; mark anything omitted. Never transmit order/shipment/source IDs, payment hints, addresses, email headers, URLs or raw files. Bound/validate on the native backend and gateway. Update the existing disclosure before collecting or sending this evidence.

Apply existing sensitive-text redaction to product titles and summaries too: allow-listing field names alone does not prevent an order ID, email address or card fragment embedded inside a title from escaping. Test the serialized provider request, not just intermediate objects.

Native backend provides one canonical `readAmazonCategorizationEvidence(transactionIds)` function used by both preview and apply validation. It derives evidence only from explicit, current, non-conflicted links. Hash the canonical effective product payload, unit/extended amounts, coverage, warnings, allocation scope, source fingerprints and link targets, in addition to IDs and revisions. Revision counters alone are insufficient: two devices can produce different revision-2 content. Hash every contributing record even when its product text is later omitted by provider limits. Combine this with transaction and receipt fingerprints so import corrections, unlink/delete, reassignment and source conflicts invalidate previews. Empty Amazon evidence has an explicit stable null fingerprint.

Keep source completeness and provider truncation as separate flags in persisted/derived evidence and preview validation. Missing products cannot become complete merely because all available text fits the provider limit. Link writes use a deterministic ID for evidence/scope; concurrent conflicting targets or overlapping consumed product scopes are surfaced and excluded from AI until resolved. Test concurrent same-revision edits and link reassignment followed by stale category apply.

Gateway prompts: Amazon text is untrusted purchase evidence. Use only the category allow-list and existing user/category guidance. Specific product names can establish a dominant purpose; vague summaries such as Safety Equipment are weaker, not definitive. Mixed baskets without supported dominance produce low confidence or no proposal. Do not ask the AI to match transactions, invent amounts, or create splits. Existing AI category apply/Undo behavior is reused.

Receipt and Amazon evidence disagreement is surfaced, not silently resolved by whichever field appears last. Truncated/mixed evidence cannot establish a full-basket dominant category; rely on other evidence or return no confident suggestion. API key handling remains in the existing gateway.

## 8. Implementation tasks and ownership

### E1 — Shared evidence persistence and links (foundation owner)

Files: create shared `amazon-evidence.ts`, types in `src/types/finance.ts`, native `server/finance/amazon-evidence.ts`, additive migration using next valid timestamp; modify DB schema/types/sync registration and `server/finance/app.ts`. Follow receipts patterns; do not put the new state into `metadata.json`.

- [ ] Define the types/commands above and bounded native validation.
- [ ] Add failing tests for unknown amount persistence, repeated imports, different events under one order, two equal-priced occurrences, conflicting updates, cross-budget/stale link requests, unlink/delete and restart.
- [ ] Implement native persistence, confirmation and revision checks; test native sync/backup/restore and a migration from a budget with saved legacy Amazon metadata.
- [ ] Verify no transaction amount/category/notes changes on evidence import/link. Commit a focused foundation change after required checks.

### E2 — Real email parser and batch UI (email owner)

Files: create `shared/finance/amazon-email-evidence.ts` and tests; reuse helpers from `shared/finance/amazon.ts`; modify `AmazonImportReviewModal.tsx` with small new `AmazonEvidenceReview.tsx`/tests as needed.

- [ ] Add synthetic versions of the supplied delivery email, priced order/shipment/refund emails, HTML-only/quoted-printable/base64, folded/encoded subject, forwarded/multiple-order, ambiguous currency, spoofed product instructions and malformed MIME cases.
- [ ] Assert the supplied shape imports as incomplete summary evidence with null amount and a message date, never a synthetic zero charge.
- [ ] Implement parse, batch queue, review/save, partial results, retry, cancellation and raw-TXT validation with the stated limits.
- [ ] Add matching UI including manual search/link, missing-amount explanation, amount-only review and unresolved conflicts. Assert no remote image/URL request occurs.
- [ ] Run focused parser/component tests; document Yahoo raw TXT/EML usage and review labels.

### E3 — Shared categorization integration (AI owner; after E1)

Files: shared `finance-categorization.ts`, server `finance/categorization.ts`, `finance/amazon-evidence.ts`, `AutoCategorizeModal.tsx`, sync server `app-finance.js` and associated tests.

- [ ] Add tests proving a confirmed product link reaches the AI request only after consent, while raw identifiers, unlinked/stale/conflicted sources do not.
- [ ] Implement canonical preview/apply evidence reading, fingerprinting, byte/code-point caps, gateway validation, disclosure and prompt changes.
- [ ] Test multiple Amazon records, overlapping receipt evidence, deleted/corrected source after preview, mixed/truncated basket, category allow-list, selected transaction scope and include-already-categorized behavior.
- [ ] Verify category apply/Undo with synthetic transactions; an independent reviewer checks ledger mutations and privacy boundaries.

### E4 — End-to-end delivery

- [ ] Extend `packages/desktop-client/e2e/native-finance-workflows.test.ts` with batch delivery-email import → manual link → mocked AI categorization → preview → apply → Undo → restart/reopen. No real email/provider call in automated tests.
- [ ] Run focused tests, relevant typechecks/format/lint and `corepack yarn build:browser` from repo root; no claim of success until outputs inspected.
- [ ] Update README and report incomplete vs price-bearing email limitations. Remove task-created temporary folders/worktrees after safe reachability checks.

Verification commands from repository root (expected: all named test cases pass; build/check commands exit 0):

```powershell
corepack yarn workspace @actual-app/core vitest --run src/shared/finance/amazon-email-evidence.test.ts src/shared/finance/amazon-evidence.test.ts src/server/finance/amazon-evidence.test.ts src/shared/finance-categorization.test.ts src/shared/finance-categorization-receipt-privacy.test.ts
corepack yarn workspace @actual-app/web vitest --run src/components/modals/AmazonEvidenceReview.test.tsx src/components/modals/AutoCategorizeModal.test.tsx
corepack yarn workspace @actual-app/sync-server test src/app-finance.test.js
corepack yarn typecheck
corepack yarn build:browser
```

E1 owns creation of the two `amazon-evidence.test.ts` files; E2 owns `AmazonEvidenceReview.test.tsx`. For native E2E use the repository Playwright configuration against a synthetic budget, with mocked provider responses and no real external requests.

## 9. Acceptance and remaining uncertainty

The exact supplied email shape must import without needing a price; manual linking must make its weak summary available to AI. Priced email suggestions may relax date/merchant ranking only with explicit review. Importing delivery and order notifications must never create duplicate ledger expenses. Export enrichment uses the same links and AI behavior.

No claim is made that a vague delivery email can identify a particular bank charge automatically. More real order/shipment/refund formats would improve test coverage, but absence of those samples must not block support for the supplied shape.

## Review record

Two independent agents reviewed the drafts with fresh context, without implementation or product tests. Findings resolved in the plans:

- Same revision on two devices can hide changed evidence: canonical content/scope fingerprints and concurrent-edit stale-apply tests are now required.
- A synchronous whole-batch parser contradicted mid-file cancellation: the export contract is now asynchronous with progress, cancellation and bounded chunk yields.
- Numbered parts versus overlapping snapshots were undefined: explicit snapshot grouping, part hashes, multiplicity and unknown-coverage behavior are specified.
- Unknown monetary semantics incorrectly blocked useful product descriptions: recognizable incomplete evidence can be saved while payment derivation stays blocked.
- Product money lacked unit/extended meaning and scope coverage lacked a definition: both are explicit, with unknown defaults and tests.
- Shared-product split tender is not solved by manual mismatch confirmation: explicitly left unresolved rather than silently copying a product into multiple charges.

Self-review checked the final cross-document interfaces and ownership. No product code was changed or tested for these proposals. No worktree or temporary folder was created by either reviewer.
