# SMS code before changing the receiving account: before and after

Captured on 2026-12-11 with `pnpm dev:wt` (local Convex, `PEY_MODE=mock`, test code `000000`).
Before is `origin/master` at `9dbd6e1`; after is this branch. Same seed data: `ana@cozi.test` and
`beto@cozi.test`, each with the test CLABE BBVA 5713. Web at 1280×900, dark mode; Android on the
`Android_17` emulator image.

| File                                | What it shows                                                          |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `web-accounts-before.png`           | `/accounts`: "Vincular cuenta" links right away                        |
| `web-link-code-after.png`           | `/accounts`: linking first asks for the code sent to •••• 1111         |
| `web-link-wrong-code-after.png`     | A wrong code is rejected                                               |
| `web-accounts-after.png`            | After the right code: the new account is linked and active             |
| `web-profile-before.png`            | `/profile`: no security phone entry                                    |
| `web-change-current-after.png`      | `/profile` → "Teléfono de seguridad": code to the current number first |
| `web-change-new-after.png`          | Then the new number                                                    |
| `web-change-done-after.png`         | After the new number's code: the row shows •••• 4444                   |
| `android-profile-before.png`        | Profile, top                                                           |
| `android-profile-after.png`         | Profile, top (unchanged)                                               |
| `android-link-form-before.png`      | Profile → Agregar: "Vincular cuenta" links right away                  |
| `android-link-form-after.png`       | Same form; the new "Teléfono de seguridad" row sits above it           |
| `android-security-row-after.png`    | The "Teléfono de seguridad" row with the masked number                 |
| `android-link-code-after.png`       | Linking first asks for the code sent to •••• 2222                      |
| `android-link-wrong-code-after.png` | A wrong code is rejected                                               |
| `android-link-done-after.png`       | After the right code: the account is linked                            |
| `android-rate-limit-after.png`      | The sixth code request in an hour is refused                           |
| `android-change-current-after.png`  | "Teléfono de seguridad": code to the current number, support hint      |
