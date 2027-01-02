# Amazon order-history PDF: page-break product text

## Decision

When the parser can establish the owning order but cannot determine whether product text on either side of a page break is one title or multiple titles, preserve both fragments in source order as unsegmented order-level product text. Do not invent a product boundary or require an extra Join/Skip confirmation merely to resolve that ambiguity. Existing transaction-match, replacement and attachment confirmations remain unchanged.

For example, preserve `Item 04 Variant` followed by `continuation Variant` for a genuinely wrapped title. Preserve `Wireless headphones Blue edition` followed by `Electric kettle Variant` the same way when they are separate products. Neither representation asserts a product count.

## Boundaries

- Carry all unsegmented sections through PDF import, matching, review and the existing Amazon Notes block under the verified order ID, including multiple page breaks in one order. Preserve their ordering and make uncertainty clear; do not invent item prices or totals.
- Never associate text across files. If a page has no surviving order-header evidence, assume it continues the preceding order without an extra ownership confirmation. This is an accepted limitation: a completely lost header cannot be distinguished from a genuine continuation and could cause misattribution. Product grouping uncertainty is not evidence of order ownership.
- Reconstruct a split or partially extracted header only when the available text uniquely supports the complete order ID and required fields. Surface a clear error when surviving evidence is incomplete or conflicting; do not invent an ID. Unrelated/unknown text, damaged controls, invalid amounts, conflicting copies and cancellations retain their existing fail-closed handling.
- Compare ordered structured content when reconciling duplicates. Preserve ownership indexing, stale-data checks, transaction matching, atomic updates, undo/redo, and protections against replacing richer priced ZIP Notes. Do not persist raw PDFs or log raw extracted text.
- Keep page-break fragment positions through duplicate reconciliation; equal displayed text can still have different ambiguous boundaries. After reconciliation, pass one ordered product-text list and an ambiguity flag to matching, review, and Notes.
- No AI call is added to importing, parsing, matching or attaching. Separately initiated AI categorization already has a consent flow and a notes-length limit; attached text outside that limit may not reach the model. Test the downstream flow without exposing real financial data.

## Synthetic evidence

The local synthetic page-break case study includes a wrapped-title PDF and a same-layout separate-product PDF. Their text positions alone do not prove whether the fragments are one item. Implementation must preserve the text for both without claiming a boundary, and tests must also cover damaged headers, controls, neighboring orders and file boundaries.
