---
name: verify-cozi
description: Verify signed-in Cozi personal and Business journeys in Chromium and the Android emulator with isolated mock payments. Use for UX changes, accessibility checks and before/after proof.
---

# Verify Cozi

Start at the repo root. Read the [feature map](features/README.md) and use each listed path for the feature under test.

## Launch

Use a disposable worktree. Node 22.18+, pnpm and the Convex backend executable in the Convex cache or pointed to by `CONVEX_LOCAL_BACKEND` are required. See [worktree setup](../../../docs/worktree-dev.md). For browser verification run in PowerShell:

```powershell
pnpm install --frozen-lockfile
npm install --prefix .dev-wt --no-save --no-package-lock playwright@1.65.1
node .dev-wt/node_modules/playwright/cli.js install chromium
pnpm dev:wt --no-emulator --seed-ux
```

With a preinstalled Playwright visible to Node from `.dev-wt`, skip both browser installation steps. For an existing headless shell, set `$env:COZI_CHROMIUM` to its executable path in the drive terminal.

The launcher assigns a free slot in `.dev-slot`, starts its local Convex backend with mock Pey, pushes the schema and functions and seeds personal and Business users. Wait for the URLs and all three users to print. Require a successful doctor and authenticated dashboard before testing. Never launch a second stack for one slot. Separate worktrees need distinct slots, data directories and browser contexts. Do not drive an existing user's browser or emulator.

For Android use the same launch sequence with `pnpm dev:apk` once and `pnpm dev:wt --seed-ux` instead of the no-emulator command. This needs the Android SDK, a compatible x86_64 AVD and the build prerequisites in worktree setup. Stop your launcher with Ctrl+C after the run.

## Doctor

In a second terminal at repo root:

```powershell
node .cursor/skills/verify-cozi/verify.mjs doctor
```

This read-only check requires the slot's mock configuration, seed identities, current transfer form module and an anonymous local auth response. Compare the printed URL to your launch terminal. A stale seed file cannot prove sign-in. The drive must reach Ana’s signed-in heading. If anything differs, stop and inspect `.dev-wt/web.log` and `.dev-wt/convex.log` before retrying.

## Drive

```powershell
node .cursor/skills/verify-cozi/verify.mjs drive
```

Chromium opens a fresh context, signs in at `/dashboard` using the labels Correo electrónico and Contraseña and the Inicia sesión button, then exercises both money forms. Other journeys use the [map](features/README.md). Local fixture emails are `ana@cozi.test`, `beto@cozi.test` and `negocio@cozi.test`, all with mock password `cozi-dev-1234`.

For the four Android journeys wait for the isolated dev client and confirm its serial against the launch output. The suite reuses a matching mock account or signs out to switch accounts. Close this thread's Device panel session before starting the runner. Keep other drivers disconnected from this emulator.

```powershell
$env:COZI_UX_DEVICE="emulator-$(5554 + 2 * [int](Get-Content .dev-slot))"
pnpm exec e2e run --config e2e.ux.config.ts --action-timeout 18000 --assertion-timeout 12000 --video off --trace off --reporter list
```

For the disposable UX build only, setting both `$env:COZI_UX_PACKAGE="com.anonymous.cozi.ux"` and `$env:COZI_UX_RESET="1"` clears its local app data before every journey. Use only with disposable fixtures. The seeded backend persists.

The default package is `com.anonymous.cozi`. Set `COZI_UX_PACKAGE` only for a dedicated custom dev build. The project runner uses the worktree Metro and local backend. For interactive device evidence in T3 use the Device panel tools and its bound session separately.

## Evidence

Store each run under `.dev-wt/verify-cozi/`. The browser helper prints its timestamped directory and captures the dashboard, invalid and corrected inputs for both forms and a successful `result.json` only after observing Convex queries and no outbound create-transfer or create-request mutation. Sign-in creates a local session. This proves a pre-submit journey only. Never submit real payments or bank information. Keep credentials, auth headers and raw socket payloads out of artifacts.

Record the tested commit, path, input, result and exit status. Pair screenshots using the same mock state, theme and viewport on each revision. Save Android runner output and device screenshots of actions and results alongside browser proof. Drive the actual controls and verify durable changes by reopening the affected user-facing list and detail. Use only the existing mock payment boundary. Treat missing fixtures and incomplete journeys as failures.

## Cleanup

The helper closes Chromium on success or failure. Stop only the launcher you started with Ctrl+C, including after a failed attempt. Clear session-only overrides you set. Reuse the slot's seed database for repeat checks. Never delete another run’s data or the evidence directory. Check that the recorded PNG files and result JSON survive shutdown with `Get-ChildItem .dev-wt/verify-cozi -Recurse`. Copy proof out before disposing of a worktree.

## Helpers

[verify.mjs](verify.mjs) takes `doctor` or `drive` as shown above and exits nonzero on failed assertions. The [Android suite](../../../tests/signed-in.android.ts) runs through the separate command above. Run `pnpm verify` for the repository checks as well.
