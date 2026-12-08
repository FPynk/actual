# Main WIP Spending Charts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Ship two independently configured spending views on the existing Main WIP dashboard.

**Architecture:** Reuse `spending-card` with two layout presets in existing metadata. Reuse `ReportCard`, `CategorySelector`, `BarGraph`, and the expenditure query; query and aggregate net transactions for the selected calendar period. Keep existing spending cards unchanged.

**Tech Stack:** TypeScript, React, AQL, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-main-wip-dashboard-design.md`.

## Global Constraints

No new widget type, schema migration, separate route, or ledger mutation. Main WIP is identified through the existing UI after merge; verification beforehand uses synthetic data only.

## Review Focus

Refunds crossing month boundaries, refund-only months, excluded transfers/split parents, reversed month ranges, and per-widget selection persistence.

## Task 1: Net category series

- [ ] Write a regression test for `buildCategorySpendingSeries` in `components/reports/spreadsheets/categorySpendingSeries.test.ts`: January $75 net, February −$10, March zero; confirm excluded rows and distinct category IDs. Cover the default twelve-month window and reversed range fallback.
- [ ] Run the focused Vitest tests and confirm they fail before adding the calculation.
- [ ] Add `resolveCategorySpendingMonths` and `buildCategorySpendingSeries` in `categorySpendingSeries.ts`. Pass in selected IDs and months; sum integer transaction amounts by category and date, excluding transfers, split parents, and off-budget rows. Reuse `makeExpenditureMetricsQuery` to fetch the underlying rows.
- [ ] Run the focused report calculation tests and confirm they pass.

## Task 2: Existing spending card variants and delivery

- [ ] Add a Playwright flow in `e2e/category-spending.test.ts` checking both menu presets, refund totals, shorter range, filter independence, reload persistence, and empty state; capture the baseline missing presets.
- [ ] Wire scoped metadata and menu presets in `dashboard.ts`, `Overview.tsx`, and `SpendingCard.tsx`; render `CategorySpendingCard.tsx` for the two presets and reuse DonutGraph (solid pie) and StackedBarGraph without drill-down. Render no new variants for legacy cards.
- [ ] Run the browser test with a disposable profile and synthetic budget. Run scoped typecheck/lint/format and branch diff checks; capture proof before and after.
- [ ] Push the reviewed implementation against `integration/finance-app`. After current-head review and checks, merge, update the local checkout, then add both cards through the requested Main WIP dashboard UI without changing transactions.
