# Amazon email pipeline — paused checkpoint

Saved 2026-12-01 at the user's request. Stop implementation until the user resumes.

## Repository state

- Workspace: `C:\Users\Andrew\Desktop\Side Projects\actual-integration` (existing integration worktree; retain).
- Branch: `agent/amazon-email-evidence`.
- Draft PR: [#85 — Add native Amazon purchase evidence and transaction links](https://github.com/FPynk/actual/pull/85), targeting `integration/finance-app`.
- Code commit: `b7d22712ccf4179b42d88f7688512486ca35e297`.
- Plans commit: `159ca67ef`.
- PR is open, not merged. Integration remains at `51678e04b`.
- GitHub CLI now authenticates successfully as FPynk. Use `gh` for PR operations; the MCP create-PR tool repeatedly displayed an invisible confirmation form and did not create a PR. PR #85 was actually created using `gh pr create`.

## Delivered so far

E1 foundation code is implemented and pushed, awaiting independent review. It adds native `amazon_evidence` and `amazon_evidence_links` tables, normalized nullable purchase data, source deduplication/conflict checks, explicit transaction linking/search, unlink/delete and fingerprint validation. These commands do not edit ledger amounts, categories, notes or splits.

Evidence types are in `packages/loot-core/src/shared/finance/amazon-evidence.ts`, re-exported by `src/types/finance.ts`. Backend implementation is `packages/loot-core/src/server/finance/amazon-evidence.ts`; commands are registered in `server/finance/app.ts`. E3 should use `readAmazonEvidenceEntries()` and only `entry.link.status === 'confirmed'` with the sole active confirmation. E3 still owns cross-source product overlap/precedence, provider redaction/limits, and canonical preview/apply fingerprints.

The actual delivery-email parser, user interface and AI connection are **not implemented yet**. The new foundation alone does not make the supplied email usable through the existing UI.

## Verification already performed

- Before product changes: existing Amazon parser/native finance tests passed 29/29; full repository `corepack yarn typecheck` passed.
- After E1: coding agent ran 33/33 focused tests covering new evidence commands, legacy finance handlers, native sync and receipt lifecycle. Command: `corepack yarn workspace @actual-app/core run test:node src/server/finance/amazon-evidence.test.ts src/server/finance/app.test.ts src/server/receipts/lifecycle.test.ts src/server/sync/sync.test.ts`.
- After E1: core typecheck (235 strict files), scoped lint/format and diff whitespace checks passed.
- SQLite snapshot restore, additive migration preservation and native CRDT replay/concurrent link conflicts were tested locally. Backup ZIP restore, cloud sync, production build and full email E2E have not yet been exercised for this feature.
- No original private email was committed or sent to a provider. All committed tests use synthetic data.

## Next steps, in order

- [ ] Review PR #85 independently for both specification compliance and code quality, especially migration, native sync, concurrent confirmations and stale targets.
- [ ] Post actionable findings to PR #85, prefixing agent-authored comments with 🤖. Resume original coding agent `amazon_email_foundation` to respond and fix; verify fixes and push follow-up commits. No fresh broad review loops without a concrete issue.
- [ ] Once E1 is accepted, branch `agent/amazon-email-review` from the reviewed foundation head. The second PR should target `agent/amazon-email-evidence` initially (stacked PR); integrate with/after #85.
- [ ] E2: implement real Amazon EML/Yahoo raw TXT batch parsing and reachable review UI, explicit save, manual/suggested transaction links and incomplete-data warnings. Preserve legacy JSON/split review.
- [ ] E3: connect confirmed Amazon product evidence to explicit Auto-categorize with disclosure, provider bounds/redaction, content fingerprints and stale apply checks; retain category allow-list/normal Undo.
- [ ] E4: synthetic end-to-end import → manual link → mocked AI preview → category apply/Undo → reload, then production build, relevant type/lint checks, README/release note and whole-feature independent review.
- [ ] Have coding agents respond to review findings, push reviewed changes and open/update the second PR. Keep code comments minimal and commits/PR titles prefixed `[AI]`.
- [ ] Export/CSV implementation remains deferred until email delivery is finished or the user changes priorities.

## Resume artifacts

- [Email design and implementation plan](../superpowers/plans/2026-11-30-amazon-email-pipeline.md).
- [Future export design and implementation plan](../superpowers/plans/2026-11-30-amazon-export-pipeline.md).
- Ignored local workflow directory: `.superpowers/sdd/2026-11-30-amazon-email-pipeline/`.
- That directory holds `progress.md`, E1 brief/report, E2/E3/E4 briefs and `review-159ca67ef..b7d22712c.diff`. Read the report for exact handler request/result types before continuing. Keep it until the feature is finished; root owns cleanup.
- Independent reviewer `amazon_email_foundation_review` was launched but interrupted at pause before delivering a review. No review verdict or approval exists. Resume it or dispatch a fresh reviewer against the saved package; do not mark E1 accepted from the implementer's own report.

## Workspace cleanup

This task created no additional worktree or clone. Retain the active `actual-integration` workspace and the ignored workflow directory for resumption; root is responsible. Existing historical `actual-fin*` and `C:\tmp` worktrees were inventoried and left untouched because this task did not create or audit them for deletion.
