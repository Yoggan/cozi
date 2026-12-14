# Payment UX fixes: before and after

Both builds ran against the same local Convex deployment and the same test data, with Pey in mock mode (`pnpm dev:wt`).
The baseline was `68097a0` (master at the time) and the fixed build was `0070b09`.
Web was captured in a browser at 412 × 915 (the order page at 412 × 1300 to fit it). Native was captured on an Android 16 emulator (`cozi_pixel`, 1080 × 2400).

Test data:

- Ana (`@ana_prueba`) and Beto (`@beto_prueba`) can receive money.
- Carla (`@carla_prueba`) has no CLABE, so she can't.
- Ana charged Beto $320 ("Boletos del cine"), and Beto's QR payment was then set to `processing`.

## Web

| Flow                        | Input                      | Before                                                                             | After                                                                                                                    |
| --------------------------- | -------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Sign in                     | Signed out, `/dashboard`   | [The header repeats "Inicia sesión" above the form](web-sign-in-before.png)        | [Only the form offers sign-in](web-sign-in-after.png)                                                                    |
| Send                        | `1,000` to `@carla_prueba` | [Continue is enabled](web-send-before.png)                                         | [The amount and the recipient are flagged; Continue is disabled](web-send-after.png)                                     |
| Request                     | `1,000`                    | [Create is enabled; the expiry is labeled only "Vigencia"](web-request-before.png) | [The amount is flagged; the label reads "Vigencia desde que creas el cobro", and 3 días is added](web-request-after.png) |
| Pay while the bank confirms | Beto opens the order       | [A new QR asks him to scan again](web-processing-before.png)                       | ["Pago anterior por confirmar" with only "Verificar pago"](web-processing-after.png)                                     |

## Android

| Flow                        | Input                | Before                                                                  | After                                                                                             |
| --------------------------- | -------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Send suggestions            | `pru`                | [Carla is suggested with "aún no recibe pagos"](native-send-before.png) | [Only people who can receive are suggested](native-send-after.png)                                |
| Request                     | `1,000`              | [Read as $1,000; Create is enabled](native-request-before.png)          | [The amount comes first and is flagged; the larger expiry options wrap](native-request-after.png) |
| Pay while the bank confirms | Beto opens the order | ["Mostrar QR" invites a second charge](native-processing-before.png)    | ["Confirmando pago" with only "Verificar pago"](native-processing-after.png)                      |

## Notes

- The processing order is a different order in some captures (`d4a3cf7f…`, `d30236f6…`, `671d35af…`). Each is the same seeded $320 request with a `processing` QR payment. Mock Pey reports any QR past its 10-minute window as `expired`, even while it's processing (`getPaymentStatus` in `pey/client.ts`), so each capture was taken while its payment was still `processing`. Live Pey only expires a QR charge that's still pending.
- The gear button at the top right of the native captures is the Expo dev-client menu.
