## Starting a new feature

Before you write code for a new feature, run a grilling session with the user: invoke the
`grilling` skill (the user may also type `/grill-me`). Walk the design tree with them until every
decision is settled, and get their confirmation of the shared understanding before you plan or edit.
If the skill isn't installed, do the same by hand: ask the open decisions in rounds with
`AskUserQuestion`, and look up facts in the code yourself instead of asking.

Skip it for bug fixes, refactors, copy tweaks, and follow-ups to a feature that was already grilled.

## Feature parity: mobile and web

Every user-facing feature ships in **both** `apps/native` and `apps/web` in the same change. When you
add or change a screen, flow, or backend call that users reach, build the matching version in the
other app before you call the work done. Reuse the same Convex functions so both apps behave the
same, and follow the `cozi-style` skill in both.

The only exceptions are things one platform cannot do: push notification settings, PIN and biometric
app lock, and photo theme backdrops stay native-only; public guest checkout, the waitlist, legal
pages, and support review queues stay web-only. If you think a new feature belongs on one platform
only, say why in the PR description.

Quick check: `grep -rhoE "api\.[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)+"` over `apps/native` and `apps/web/src`, then
compare. A function used in only one app is either on the exception list above or missing from the
other app.

## Visual evidence for UI changes

Every pull request that changes what users see or how they interact with the app needs before-and-after
screenshots or short recordings for each affected screen or flow on each affected platform.

- Capture the baseline from the base branch before editing and the updated build from the PR branch.
  Match the viewport, screen state, and data. For a new screen or flow, capture its entry point on
  the baseline.
- Capture native changes on an Android emulator or iOS simulator and web changes in a browser.
- Put the captures side by side under `## Before / After` in the PR description. Verify that
  reviewers can open them before requesting review.
- If evidence is unavailable, explain why in the PR description and keep the PR in draft.

## Agent skills

### Issue tracker

Use GitHub Issues in `Yoggan/cozi`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Use the single-context layout. See `docs/agents/domain.md`.

## Before you finish

Run `pnpm verify` after your final edits. It runs the type, lint, formatting, and test checks used by CI. Fix failures and rerun it before reporting completion. If the local environment blocks verification, report the reason and confirm the same command passes in CI for the final commit. On a fresh checkout without app environment files, use the Convex environment values from `.github/workflows/ci.yml`.

## Merging a PR

1. If the PR is behind `master`, update the PR branch and push so GitHub runs CI on the new head.
2. Confirm the branch is current with `master` and find "Lint, types, and tests" for the current PR head. If the check is missing, inspect the CI run for that head.
3. Merge after GitHub reports the check passed for that head. When authorized to merge while checks are pending, use GitHub auto-merge to wait for them.

## Review guidelines

Cozi moves real money over CoDi via Pey. Review with that in mind.

- Treat money paths as P1: amounts, splits, refunds, closeouts, billing, Pey calls and webhooks
  (`packages/backend/convex/{pey,billing,refunds,orders,p2p,requestSplit,closeout}*`). Flag wrong
  rounding, float math on money, double charges or refunds, and missing idempotency.
- Flag any Convex query or mutation that skips the auth check or lets one user read or change
  another user's or business's data.
- Flag webhook handlers that skip signature checks, and secrets or tokens in code or logs.
- Flag schema changes in `packages/backend/convex` that break existing data without a migration.
- Flag new money or auth logic that ships without a test.
- UI PRs need before/after screenshots or recordings in the description.
- Skip style and formatting nits: Oxlint and Oxfmt handle those.
