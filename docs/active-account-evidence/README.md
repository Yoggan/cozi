# Active bank account: before and after

Captured on 2026-12-10 with `pnpm dev:wt` (local Convex, `PEY_MODE=mock`). Before is `origin/master`
at `cad56b5`, after is `b2f3bc5`. Both use the same data: `ana@cozi.test` with two verified CLABEs,
Banorte 0482 (active) and BBVA 5713.

| File                        | What it shows                                                          |
| --------------------------- | ---------------------------------------------------------------------- |
| `web-before.png`            | `/accounts`: both accounts are labelled "Activa"                       |
| `web-after.png`             | `/accounts`: one active account and a "Usar como cuenta activa" button |
| `web-switch-after.mp4`      | Making BBVA the active account on the web                              |
| `android-list-before.png`   | Profile: no way to tell which account receives payments                |
| `android-list-after.png`    | Profile: "Activa" chip and "Aquí recibes tus pagos"                    |
| `android-detail-before.png` | BBVA detail says "¡Tu cuenta está activa!" but receives nothing        |
| `android-detail-after.png`  | BBVA detail: "Tu cuenta está verificada" and the switch button         |
| `android-switch-after.mp4`  | Making BBVA the active account from its detail screen                  |
