# Running several worktrees at once

`pnpm dev:wt` starts this worktree's own stack: a local Convex backend, the web app, Metro and an
Android emulator. Each worktree gets a port slot, so two worktrees run side by side without
sharing ports, data, or a device.

```sh
pnpm install
pnpm dev:apk      # once per machine, and again when native deps or app.config.ts change
pnpm dev:wt       # flags: --no-emulator, --headless, --no-launch, --seed, --seed-ux
```

The launcher needs Node 22.18 or newer, because it imports TypeScript with Node's built-in type
stripping.

Use a locally installed Convex backend. The launcher uses the binary in Convex's cache or the one
you point to with `CONVEX_LOCAL_BACKEND`. You can get the binary from the
[Convex backend releases](https://github.com/get-convex/convex-backend/releases).

When everything is up it prints the URLs and the test accounts. Ctrl+C stops the whole stack,
including the emulator.

## Slots

The first run picks the lowest slot that no other worktree has saved and whose ports are free.
It saves the slot in `.dev-slot` (gitignored), so the ports stay the same on later runs.

| Slot `n` | Port      |
| -------- | --------- |
| Web      | 3001 + n  |
| Metro    | 8081 + n  |
| Convex   | 3220 + 2n |
| HTTP     | 3221 + 2n |
| Emulator | 5554 + 2n |

To pick a new slot, delete `.dev-slot`.

## Backend

Each worktree runs the Convex local backend from `.dev-wt/`, using the same binary as
`tools/start-pilot-lan.mjs`. It runs with `PEY_MODE=mock`, and `SITE_URL` and `EXPO_WEB_ORIGINS`
point at this worktree's own web and Metro ports, so sign-in works in every worktree. The
`.env` files and the shared dev deployment are not touched: the web and Metro processes get
the local backend URLs through env vars, and Metro uses its own `.dev-wt/metro-tmp/` temp/cache
directory so inlined `EXPO_PUBLIC_CONVEX_*` URLs never bleed across worktrees. `convex dev` keeps
pushing function changes to the local backend only. Each slot also has its own auth cookie prefix,
so both web apps can stay signed in within the same browser profile.

The first run creates two users who have finished onboarding: `ana@cozi.test` (`@ana_prueba`) and
`beto@cozi.test` (`@beto_prueba`), both with password `cozi-dev-1234` and security phones `55 1111 1111` and `55 2222 2222`
(the SMS code is always `000000` in mock mode). It also creates one request
from Ana to Beto and one transfer from Beto to Ana, each with its chat thread. To add the same
records again, run `pnpm dev:wt --seed`. To start from an empty database, stop the stack and
delete `.dev-wt/`.

## Android

`pnpm dev:apk` builds one debug dev-client APK for all worktrees and saves it at
`%LOCALAPPDATA%\cozi\cozi-dev.apk`. CMake fails on the deep `.cxx` paths under
`node_modules/.pnpm`, so the build runs in a short-path checkout of `HEAD` (`C:\czapk`, or set
`COZI_APK_BUILD_DIR`) that uses hoisted `node_modules`. It builds for x86_64 only.
On Windows, enable long paths and install CMake 3.31.6 in the Android SDK. The build selects it
for this command so it can use Ninja 1.12.1. Build the APK before starting the worktree stacks
to leave memory available for native compilation. See [Expo's Windows build guide](https://docs.expo.dev/troubleshooting/windows-long-paths/).

`pnpm dev:wt` copies the `Android_17` AVD configuration (or set `COZI_AVD`) into an isolated
slot-named AVD (`<avd>_wt<slot>`) under `.dev-wt/avd/` while sharing the installed Android system
image. Each worktree boots on its slot's port without touching or locking the shared AVD, keeps its
own Quick Boot snapshot (so repeat runs boot quickly and use ~1.5 GB of private commit memory each),
and pre-starts `netsimd` on Windows so parallel cold boots do not race. The launcher installs the
APK, maps the Metro and Convex ports with `adb reverse`, and opens the app against this worktree's
Metro. On a 32 GB machine plan on two emulators at a time. Pass `--headless` (or set
`COZI_EMULATOR_HEADLESS=1`) to run without an emulator window (useful with a device panel), and
`COZI_EMULATOR_RAM_MB` to request a different RAM allocation subject to the Android image's minimum.

Pass `--no-launch` to install the APK and set up the port forwards, then open the printed
app link from a device manager.

## Signed-in Android tests

Use a dedicated worktree emulator with a fresh or unchanged mock account. The tests reuse the
expected mock identity or sign out to switch fixtures. Start the local stack with
`pnpm dev:wt --seed-ux` and wait for its emulator and Metro to finish loading.

This flag keeps Ana's pending $250 request to Beto available and adds
`negocio@cozi.test` with the same password, Café de la Plaza, and a two-item $90 counter
order. It reuses matching drafts on later runs. Regular launches keep the original seed.

Use the emulator serial printed by that worktree. For example, in a second PowerShell terminal
for slot 1, run

```powershell
$env:COZI_UX_DEVICE="emulator-5556"
pnpm exec e2e run --config e2e.ux.config.ts --action-timeout 12000 --assertion-timeout 7000 --video off --trace off
```

For a disposable `com.anonymous.cozi.ux` build only, set `COZI_UX_PACKAGE` to that exact ID and
`COZI_UX_RESET=1` to clear the test app's local storage before each journey. This includes saved
accounts and settings. The seeded backend remains intact. Release the Device panel session before
starting the runner. A stale device claim can outlive a closed app. Check its session and workspace
before retiring an abandoned claim. Never take over an active session.

The default package is `com.anonymous.cozi`. Set `COZI_UX_PACKAGE` only for a custom development
build. The runner checks the worktree device and mock configuration before interacting with the
app. The four journeys check Enviar and Cobrar, activity and conversations, profile and settings,
and Business orders. They stop before submitting payments, messages or bank details.
