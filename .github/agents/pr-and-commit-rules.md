# PR and Commit Rules for AI Agents

This file lists the PR and commit rules you have to apply yourself.

## Pull Request Rules

### PR titles

Start all agent-authored PR titles with `[AI]`.

### Draft PRs

Open a PR as a draft while the work is still in progress, and mark it ready for
review once it is done.

### PR description

Use the PR template (`.github/PULL_REQUEST_TEMPLATE.md`) as the body and keep
every heading. A hook checks the body when you create the PR through the
GitHub MCP tool, and CI checks it on the PR itself however it was created.

- **NEVER fill in the PR template** (`.github/PULL_REQUEST_TEMPLATE.md`). Create
  the PR with that template as the body, unmodified — leave all blank spaces and
  placeholder comments as-is, and leave every checklist box unchecked. The human
  who tested the change fills in the Description, Related issue(s), Testing, and
  Checklist sections.
  The completed Description and Testing sections must total at most 150 words.

### Proof is mandatory

**Every PR that changes app code must prove that it works.** Agents post proof
in a PR comment so the author can fill the "Proof" section. Follow the
`proving-actual-changes` skill
(`.claude/skills/proving-actual-changes/SKILL.md`).

## Do not create GitHub issues

**Agents must never create GitHub issues.** Filing an issue is a human
decision — neither the GitHub MCP tools (`issue_write` with method `create`)
nor the `gh` CLI (`gh issue create`) may be used to open one; agent hooks
block both. If you believe an issue should exist, share the proposed title
and body with the user and let them file it. Updating existing issues (and
commenting on them) remains allowed.

## GitHub comment, review and issue prefix

**Prefix everything you post to GitHub with the robot emoji 🤖** — pull-request
and issue comments, pull-request reviews (including inline review comments), and
the title and body of issues you edit. This keeps agent-authored content
visibly marked. Do not add the robot emoji to PR titles or commit messages.

Write the text normally; just make sure 🤖 is the first character (for issues,
on both the title and the body).

This applies only to comments **you** author — bots like CodeRabbit post under
their own identity and are not affected.
