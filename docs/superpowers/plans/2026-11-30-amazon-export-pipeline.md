# Amazon extracted export ingestion and categorization implementation plan

> For agentic workers: use `superpowers:subagent-driven-development` or `superpowers:executing-plans` when implementation is requested. Track execution using the checkboxes below.

Status: proposed design and implementation plan; prepared 2026-11-30. Shared architecture and commands: [email plan, sections 5–7](2026-11-30-amazon-email-pipeline.md#5-shared-contract-owned-by-this-plan-required-by-both-pipelines).

**Goal:** Let the user unzip Amazon's data download, select the resulting relevant CSV files in Actual, review purchase-to-transaction links, and use product details when explicitly running AI categorization.

**Architecture:** A small CSV adapter produces the shared normalized Amazon evidence records. Existing bank transactions stay the accounting source of truth. Export order/item amounts produce review suggestions, not new expenses or assumed card charges.

**Tech stack:** Existing TypeScript/React/native Actual DB/sync and installed `csv-parse` dependency. No archive processing, Python service, scraping extension or Amazon login in Actual.

**Spec:** Sections 1–6 of this document plus the shared email-plan contract define the proposed design; sections 7–8 define execution. Global constraints and common verification commands are inherited from the email plan.

**For execution agents:** Execute the shared foundation only once, owned by E1 in the email plan. This adapter/UI can be built in parallel against its published types; E3 owns the common AI boundary.

## 1. What Amazon's export looks like: evidence and limits

Research inspected 2026-11-30. Public URLs below are upstream sources, not an Amazon versioned schema guarantee. No export from this user's account has been inspected yet.

| Claim | Inspected source | Evidence level |
| --- | --- | --- |
| Amazon lets a user request selected personal data, confirm by email and download when ready | [Amazon: Request your personal information](https://www.amazon.com/gp/help/customer/display.html?nodeId=TP1zlemejtTn6pwYKS) | Official workflow; does not specify CSV schema or guarantee turnaround |
| Retail history and returns are supplied as `Retail.OrderHistory.1.csv` and `Retail.OrdersReturned.Payments.1.csv` in an extracted ZIP | [Original author of amazon-orders-to-transactions](https://github.com/holocronweaver/amazon-orders-to-transactions#usage) | First-hand consumer implementation; not official Amazon schema |
| Retail header includes order/date/currency/unit price/tax/shipping/discounts/total owed/shipment subtotal/ASIN/quantity/product name/statuses/payment instrument | [Published CSV header](https://github.com/karmenrai2/Amazon-Wrapped/blob/main/Retail.OrderHistory.1.csv) | Direct sample artifact; do not copy its customer rows into fixtures |
| Alternate filenames include `Order History.csv`, `Refund Details.csv`, `Digital Orders Monetary.csv`, `Digital Orders.csv`, `Digital Content Orders.csv` | [amzn-orders source](https://github.com/fbricon/amzn-orders/blob/main/amazon_spend.py) and [author's format table](https://github.com/fbricon/amzn-orders#how-it-works) | Source parser supports these names; their availability for this user is unverified |
| Order-item aggregation is not guaranteed to reproduce bank charges; order-vs-shipment charging varies | [Original converter limitations](https://github.com/holocronweaver/amazon-orders-to-transactions#usage) | Author's observed limitation, not a universal bank-charging specification |

Therefore plan for CSV input, not a promised Amazon JSON format. Filename detection is a convenience; header/schema recognition is authoritative. Do not claim the current JSON parser already accepts these CSVs: [current upload rejects other extensions](../../../packages/desktop-client/src/components/modals/AmazonImportReviewModal.tsx#L109), and [parseAmazonJson](../../../packages/loot-core/src/shared/finance/amazon.ts#L202) operates on JSON records.

### Expected retail fields and proposed interpretation

| Observed field | Use | Caution |
| --- | --- | --- |
| Website, Order ID | Marketplace and order join key | Namespace by user's import profile; order ID is not bank transaction ID |
| Order Date, Ship Date | Separate dates for order and shipment | Preserve original timezone/date semantics; don't use order date as guaranteed posting date |
| Product Name, ASIN, Quantity | Local product evidence | ASIN retained locally only if needed to disambiguate; AI receives name/quantity |
| Currency, Unit Price, Unit Price Tax | Currency and item calculation evidence | Validate precision and quantity semantics; no silent exchange conversion |
| Shipping Charge, Total Discounts | Order/item adjustments | Do not sum repeated aggregate fields without validation |
| Total Owed | Reported line amount candidate | Observed consumer source treats it as per-item; verify quantity/tax/shipping semantics on user's layout |
| Shipment Item Subtotal, Shipment Item Subtotal Tax | Shipment grouping/amount hints | Repeated subtotal is not additive; equal subtotal is not a shipment identifier |
| Order Status, Shipment Status | Cancelled/pending/completed status | Status vocabulary varies; unknown statuses need review |
| Payment Instrument Type | Local confirmation clue | Not enough to assign a specific Actual account automatically; strip before AI |
| Addresses, tracking, gift/recipient/serial information | Ignore | Not needed for categorization; do not persist or transmit |

Return parser column aliases observed in the source include `OrderID`/`Order ID`, `AmountRefunded`/`Refund Amount`, `RefundCompletionDate`/`Refund Date`, `Status`/`Payment Status`, and Currency. Digital source uses DeliveryPacketId, BaseCurrencyCode and TransactionAmount, with dates in a separate digital-orders file. These are adapter candidates requiring fixtures, not guaranteed account headers.

Illustrative synthetic shape (not an exact Amazon download or proof of field semantics):

```csv
Website,Order ID,Order Date,Currency,Unit Price,Quantity,Total Owed,Shipment Item Subtotal,Ship Date,Product Name
Amazon.com,000-0000000-0000001,2026-11-01,USD,10.00,1,10.80,30.00,2026-11-02,Notebook
Amazon.com,000-0000000-0000001,2026-11-01,USD,20.00,1,21.60,30.00,2026-11-02,Desk organizer
```

This example must not become an assertion that a real bank charge equals 30.00, 32.40, or either line amount. The adapter must establish the layout's monetary meaning or mark candidates derived/uncertain.

## 2. Approaches and recommendation

1. Ask the user to convert exports into custom JSON: technically reuses the importer but imposes repeated user work; reject.
2. Accept the extracted CSV files directly, recognize supported headers, and show a preview: recommended. Existing dependencies suffice.
3. Upload ZIPs, scrape Amazon, or ingest PDFs first: unnecessary for the requested workflow; defer.

User workflow: request Amazon order data → download → unzip locally → Amazon review → choose Export files → multi-select retail history and returns CSVs → inspect summary → Save imported purchases → review/link transactions → select transactions → Auto-categorize. No custom scripts or spreadsheet edits.

## 3. Input and validation

- Accept multiple `.csv` files in one chooser/drop. Flat file selection is the required portable path; folder selection is optional convenience and cannot be a dependency. Handle numbered parts `.1`, `.2`, etc. without relying on filenames alone.
- Reuse installed `csv-parse` 7.0.1; its inspected `node_modules/csv-parse/package.json` exports `csv-parse/browser/esm` and `csv-parse/browser/esm/sync`. The [official browser distribution documentation](https://csv.js.org/parse/distributions/browser_esm/) describes these paths, and the [stream API](https://csv.js.org/parse/api/stream/) accepts incremental writes. This confirms packaging/API availability, not our unbuilt integration. Use the browser-compatible incremental parser in the native browser backend and test the actual worker bundle; current bank import's synchronous path is not proof of mid-file cancellation.
- Initial limits: 100 files, 10 MiB/file, 50 MiB/batch, 50,000 rows/batch, 32 KiB/field. Show actionable limits; no silent truncation. Parse incrementally/per-file, yield between chunks, and cancel between chunks so the UI stays responsive. Partition large history into selectable date ranges if needed; do not inherit the legacy 5,000-record cap silently.
- Feed at most 64 KiB of text per parser write, drain emitted rows and yield to the event loop before the next chunk. Check `signal.aborted` before every write and during row draining. Preserve parser state across quoted newlines/chunk boundaries; never split CSV by line manually. Return drafts produced before cancellation only as unsaved preview, clearly marked cancelled; save is a separate explicit action. Use the shared asynchronous signature, snapshot IDs and progress callback.
- Handle UTF-8/BOM, quoted commas/newlines, CRLF, header whitespace/case, missing optional columns, literal Not Available, empty files and duplicates. Unsupported encoding or delimiter must show an error instead of corrupting data. Initial support is UTF-8 comma CSV only; add dialects only with evidence.
- Recognize a priced retail profile from Order ID, Product Name, Currency and Order Date plus at least one recognized monetary column. Recognize an incomplete retail record from clear Order ID and Product Name headers even if money/date is missing; retain nullable fields and offer manual linking. Returns are recognized by order/refund columns; include source preview and confidence in the detected profile. Unknown schema/uncertain column identity blocks affected rows. Uncertain monetary meaning blocks payment-candidate generation only: clearly identified product descriptions can still be saved as incomplete evidence.
- Preserve original strings while reviewing, but persist only normalized allow-listed fields. Decimal parsing must validate ISO currency exponent and convert directly to integer minor units without floating-point accumulation. Ambiguous dates/decimals are errors for that row, never guessed. Formula-looking text is inert text, never executed or rendered as HTML.
- Ignore unsupported/unrelated files with names/reasons; never report them as imported. Digital files with a recognized profile may import as incomplete/unmatched evidence but must not pretend to have a currency/amount/title that is absent. No promise of complete digital support without a layout fixture.

## 4. Normalize, deduplicate and preserve provenance

Use `AmazonEvidenceDraft` and shared persistence from E1. Keep retail item observations separate from independently verified charges. Group local display by profile/marketplace/order ID, then proven shipment identity when available. Retain row-level provenance and amount basis.

Repeated files and overlapping exports must not duplicate product evidence. Without stable line IDs, compute a canonical row fingerprint over relevant normalized values and preserve multiplicity within each complete source snapshot. Across complete overlapping snapshots use maximum observed multiplicity, not sum. A quantity=2 row remains one observation with quantity 2; two identical rows in one source remain two occurrences. Ambiguous partial-overlap/changed-row identities create a conflict preview rather than a destructive merge. Test old email summary plus new export detail: summary remains provenance, products appear once in AI evidence.

Snapshot boundary: one selected set of numbered retail parts from the same downloaded export is one snapshot; sum occurrences across its distinct parts after dropping exact duplicate files by content hash. Separate downloaded exports are separate snapshots; do not sum them as parts. The import preview proposes sets by layout and numbered filenames, and lets the user correct the grouping. If provenance is unclear, mark the set partial/unknown, preserve observations, and exclude unresolved overlap from AI rather than applying the maximum-multiplicity rule to guessed sets. A later smaller snapshot never silently deletes previously confirmed products.

Re-import is previewed as unchanged/added/enriched/conflicting. A changed export cannot overwrite a confirmed link's reviewed product scope invisibly. Increment revision, invalidate existing AI proposals and request link re-review as appropriate. Repeated events do not consume additional ledger charges automatically.

## 5. Reconstruct candidate payment amounts carefully

1. Prefer an explicit charge/refund amount with identity and currency if the selected layout provides it.
2. A fully validated single-shipment order with reconcilable tax/shipping/discounts may expose a derived order-charge candidate. Label it derived, display the calculation and require confirmation.
3. Repeated shipment subtotals are hints. Never group solely by Order ID + subtotal: two shipments can have the same price. Ship date/explicit shipment identity strengthens grouping but is not always unique; unresolved groups stay ambiguous.
4. Order total and shipment total are alternative hypotheses, not separate purchases. Once a confirmed link consumes a scope, competing hypotheses cannot independently claim the same products. Do not enumerate arbitrary item subsets to force an amount match.
5. Refunds are distinct inflows. Only completed refunds become payment candidates; pending returns are status evidence. Keep refund completion date and product scope where available; no invented item assignment for order-level refunds.
6. Gift-card/split-tender/store-credit adjustments can make bank charge differ from order total. Without explicit payment data, offer manual link with the mismatch displayed and confirmed product scope. No guessed balancing line or new ledger expense. One indivisible product funded by two Actual transactions remains unresolved in this first version: no automatic amount allocation or duplication of the full product evidence onto both transactions. Disjoint known item subsets may be linked separately; a single selected card charge may receive reviewed partial/unknown-scope evidence, which cannot establish whole-basket monetary dominance.
7. Match known currency/direction/exact amounts within the selected account and date window using the shared policy. Unknown currency, ambiguous date, repeated price or multiple targets requires manual review. Optional manual searches can select a different account/date range explicitly.

## 6. AI categorization and financial behavior

Use E3's canonical Amazon product-evidence reader and provider contract; do not create a second OpenAI route or call AI during import. Only products in a confirmed transaction scope inform that transaction. The user chooses allowed categories, scope and whether already-categorized transactions are included through existing settings.

For a clearly dominant basket, propose one allowed transaction category; for mixed/uncertain basket, low confidence/no suggestion. Known item amounts may support dominance; missing amounts cannot be fabricated. Imports may expose item details without restoring the removed general receipt line-item editor. Automatic ledger splitting is outside these pipelines; retain existing separately confirmed balanced Amazon split functionality only for fully supported records.

## 7. Implementation tasks

### X1 — Export profile research fixtures and CSV adapter (export owner)

Files: create `shared/finance/amazon-export.ts`, `amazon-export.test.ts`; shared types owned by E1. Document evidence in `docs/project/amazon-export-formats.md` during implementation.

- [ ] Inspect the user's file headers and representative redacted rows if available; pin tested profiles. If not, implement the observed classic profile with synthetic fixtures and mark user-format acceptance unverified.
- [ ] Add failing tests for numbered retail files, quantity>1, duplicate rows/files, BOM/quotes/newlines, missing price/currency, unknown status, refunds-before-retail, incomplete digital data and malformed/oversized CSVs.
- [ ] Implement `parseAmazonExportFiles(files)` returning shared import results, profile/row errors and nullable facts. Reconcile money only where the profile's semantics are tested; otherwise emit review warnings.
- [ ] Test price/tax/shipping/discount arithmetic, equal-price shipments, order-vs-shipment alternative hypotheses, cancelled orders, partial refunds and gift-card ambiguity. Commit after focused tests/checks.
- [ ] Assert occurrence counts for identical rows spanning two numbered parts, reimport of one part, and a later overlapping export; assert quantity multiplication once, source coverage separate from truncation, and product-only saving when monetary meaning is uncertain.

### X2 — Shared import review and matching (after E1; coordinate E2)

Files: modify `AmazonImportReviewModal.tsx` and new shared review component from E2; add server methods in `server/finance/amazon-evidence.ts` without touching the legacy JSON apply parser unnecessarily.

- [ ] Add Export files input mode with multi-select CSV and summary, row diagnostics, retry/cancel and explicit save.
- [ ] Use the same scope/link actions as emails, with source-specific amount-basis explanation. Preserve unchanged links and mark changed/conflicting scope for re-review.
- [ ] Test repeated import, email/export enrichment, manual selection, incorrect target currency, two equal totals and excluded ledger target types. No duplicate ledger transactions or silent split/category mutation.

### X3 — End-to-end acceptance (after E3)

- [ ] Add a native workflow test: import two retail parts plus returns → review → save → link charge/refund scopes → run mocked AI on selected rows → check product evidence/allow-list → apply → Undo → reload.
- [ ] Test import correction/unlink after AI preview; applying the obsolete proposal must skip as stale. Exercise two-device sync/backup restore of normalized evidence and links.
- [ ] Benchmark a synthetic 50,000-row/50 MiB bounded batch: responsive progress/cancel, deterministic duplicate counts and no accidental legacy record-cap failure. Exact acceptance is no freeze >1 second between progress yields and completion under 60 seconds on the recorded test machine; report measurements rather than assume them.
- [ ] Run focused tests, type/format/lint checks and production browser build. Document exactly which export layouts were tested and what remains unsupported.

Adapter verification command from repo root: `corepack yarn workspace @actual-app/core vitest --run src/shared/finance/amazon-export.test.ts`. Expected: every retail/returns/profile/money/dedup test passes. Run shared foundation/UI/AI verification commands from the email plan for end-to-end delivery; no live-provider call is needed.

## 8. Order of execution and review focus

E1 shared storage/types → E2 email and X1 export adapter in parallel → shared UI integration X2 → E3 common AI → E4/X3 end-to-end verification. One owner at a time for shared UI/types/AI files. Each pipeline is usable independently once its adapter and the common foundation are complete.

Most important review cases: amountless delivery email, repeated identical product occurrences, two equal-priced shipments, order charged over several transactions, and evidence corrected after AI preview. Tests above must cover all five. Financial mutations/migrations and provider privacy get an independent implementation review.

## 9. Acceptance and unverified details

User can select extracted relevant CSVs directly, import all supported parts, link existing transactions and use product descriptions in explicit AI categorization. Repeated imports do not multiply items/expenses. No raw export or personal addresses/payment details reach the AI. Incomplete/unknown schemas are clearly reported rather than accepted as zero-valued purchases.

The actual user's CSV headers, field semantics, account export variants and payment completeness remain unverified until a sample is available. Public source implementations are useful evidence, not proof that every layout or generated charge matches this user's bank. This does not prevent designing or implementing the supported adapter and incomplete-evidence workflow.

## Review record

Fresh-context email and export reviewers found gaps in snapshot identity, product monetary semantics, source completeness, incomplete-record saving and async parser cancellation; all are resolved in this document and the shared contract. Canonical content hashing also addresses same-revision concurrent edits. Shared-product split tender is explicitly unresolved rather than falsely represented as supported. See the [email plan review record](2026-11-30-amazon-email-pipeline.md#review-record) for the complete disposition. This was a plan review, not executed product validation.
