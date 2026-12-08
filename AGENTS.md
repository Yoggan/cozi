## Feature parity: mobile and web

Every user-facing feature ships in **both** `apps/native` and `apps/web` in the same change. When you
add or change a screen, flow, or backend call that users reach, build the matching version in the
other app before you call the work done. Reuse the same Convex functions so both apps behave the
same, and follow the `cozi-style` skill in both.

The only exceptions are things one platform cannot do: push notification settings, PIN and biometric
app lock, and photo theme backdrops stay native-only; public guest checkout, the waitlist, legal
pages, and support review queues stay web-only. If you think a new feature belongs on one platform
only, say why in the PR description.

Quick check: `grep -rhoE "api\.[a-zA-Z]+(\.[a-zA-Z]+)+"` over `apps/native` and `apps/web/src`, then
compare. A function used in only one app is either on the exception list above or missing from the
other app.

## Visual evidence for UI changes

Every pull request that changes the UI must include before-and-after screenshots or recordings for
each affected screen or flow on each affected platform. Capture the PR baseline and the updated
build at matching viewport sizes and with comparable data. For a new screen or flow, show its
entry point in the baseline. Add the evidence to the PR description before requesting review and
verify that reviewers can open it from the PR.

## Agent skills

### Issue tracker

Use GitHub Issues in `Yoggan/cozi`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Use the single-context layout. See `docs/agents/domain.md`.
