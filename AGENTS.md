## Pull requests need visual evidence

Every PR that changes anything a user can see (native or web UI, copy, layout, keyboard or navigation behavior) must include **before and after** screenshots, or short screen recordings for motion and interaction, in the PR description.

- Capture "before" from the base branch before you change code, and "after" from your branch, on the same screen and in the same state.
- For `apps/native`, capture on a real Android emulator or iOS simulator (both when the change is platform-specific). For `apps/web`, capture in the browser.
- Put them side by side in a `## Before / After` section of the PR body.
- If you cannot capture evidence, say so in the PR body and why. Do not open the PR as ready for review without it.

## Agent skills

### Issue tracker

Use GitHub Issues in `Yoggan/cozi`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Use the single-context layout. See `docs/agents/domain.md`.
