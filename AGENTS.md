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
