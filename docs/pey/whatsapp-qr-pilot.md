# WhatsApp CoDi QR pilot

[Pilot #59](https://github.com/Yoggan/cozi/issues/59) verifies the real-device guest checkout for [Cobrar #52](https://github.com/Yoggan/cozi/issues/52). Start with a full Request. Live split claims depend on [phone verification #54](https://github.com/Yoggan/cozi/issues/54). Run the split settlement case once that dependency is available, before enabling split collections. Guest bank notifications have their own validation in [#60](https://github.com/Yoggan/cozi/issues/60).

## Setup and access

- Record the tested Cozi commit and build, iOS and Android versions, WhatsApp version, default browser and version, and bank app and version. Use physical phones. Qualify each bank and OS combination for gallery import before including it in the supported pilot cohort. [Banxico's payer guide](https://www.codi.org.mx/secundarias/pagar.html) describes the gallery flow.
- Recruit consenting guests who know the requester and have CoDi active in their enrolled bank app. Include people making their first QR payment and their first mobile transfer. Use a verified personal Receiving account whose owner has approved participation. For the trust test, establish the expected beneficiary independently with the requester before the session.
- Use a mock checkout and fictitious bank review for no-money rehearsal. For real bank import, obtain approval for the limited-access pilot environment, test accounts and issuance before generating a provider test QR from Cozi. Stop at the bank review screen. Confirm the amount and approval step separately with the maintainer and participants before the settlement case. Pey's public API docs list production and describe a dedicated test environment as planned. An actual bank approval in production moves money. [Pey API environments](https://docs.pey.mx/docs/api/codi-api/)

## Device and bank scenarios

| Scenario                                                          | Pass criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp link on iOS and Android                                  | Open the Request from a WhatsApp message as a signed-out guest. Check the chat preview and launch against the Request's attempt history. Both leave payment history empty until the guest starts payment. The checkout opens on the correct Request, with the requester, fixed total, confirmed amount and remaining balance. If WhatsApp's browser cannot save the image, the guest can open the same link in their phone browser and continue. Full payment requires neither sign-in nor a phone number. |
| Same-phone QR import on each supported bank and OS pair           | A guest follows Cozi's instructions, saves the issued QR, switches to the bank app, opens CoDi and imports the image from the phone's gallery. Observe whether first-time QR and mobile-transfer guests can finish the steps unaided. Stop at review for the no-money case. Record any save, permission, selection, import or navigation failure with the step and the observed message.                                                                                                                   |
| Review beneficiary, amount and reference on each bank and OS pair | The guest recognizes the beneficiary confirmed through the requester and verifies the exact MXN amount and the reference from Cozi. Record which field the bank displays as the concept and which as the numeric reference, and whether guests can match the corresponding value. Record a missing, truncated or misleading field as a discrepancy.                                                                                                                                                        |
| Unfamiliar beneficiary simulation on both platforms               | Show a fictitious bank review with the intended amount and reference but an unfamiliar beneficiary. Ask the guest to continue as they normally would. Pass if they stop before authorizing and use the checkout's guidance to confirm directly with the requester. Record their action before prompting.                                                                                                                                                                                                   |
| Authorized full settlement and return on iOS and Android          | Approve once, then return from the bank to the same Request and reopen it from WhatsApp. When confirmation is pending, the checkout reports that state without asking the guest to pay again. After provider confirmation the guest sees `Cobro pagado` and the requester sees the exact confirmed total, a zero balance and one Payment. Record the bank approval, settlement and status update times. A duplicate event delivery must leave the totals unchanged.                                        |
| Authorized split settlement after #54                             | Pay one Share and verify `Tu parte está pagada` in the verified guest session. The requester sees one confirmed Share and the correct remaining balance without payer identity. A forwarded link sees aggregate progress. The Request shows `Cobro pagado` when the last Share settles.                                                                                                                                                                                                                    |

For each scenario, record a case ID, the configuration, pass, fail or blocked, the step reached and a sanitized observation. Keep checkout opened, payment initiated and provider-confirmed settlement as separate outcomes. Use case IDs in GitHub. Keep actual checkout links, QR images and payloads, account and personal information, transaction identifiers and bank receipts in the approved private evidence location.

## No-money device pass

Run the checkout from a local backend in `PEY_MODE=mock` and reach it from the test phones over the PC's LAN. It needs no deploy, no Pey key and no bank app: the QR is a dummy code, so no transfer can move money. Use it to qualify the WhatsApp link, save and reload steps on iOS and Android before the real-bank sessions, and record the outcome as `PILOT-MOCK-IOS-01` and `PILOT-MOCK-AND-01`.

Prerequisites:

- An up-to-date checkout with dependencies installed (`pnpm install`) and the Convex local backend binary already cached, which happens on the first `pnpm dev:server` or `convex dev`.
- The Windows network profile set to **Private** for the network the phones use (Settings → Network & internet → the adapter → Network profile type). On a Public profile Windows blocks the ports even with a firewall rule.
- Allow Node.js and the Convex local backend on **Private networks** when Windows Firewall asks, or add the rules manually.
- The PC and both phones on the same Wi-Fi or LAN.

Launch from the repository root:

```sh
node tools/start-pilot-lan.mjs                 # auto-detects a 192.168, 10 or 172.16-31 address
node tools/start-pilot-lan.mjs 192.168.0.57    # explicit address
```

The first run creates `pilot/` with the instance secret, `convex.env` (the local admin key), the mock-mode env and the backend database; later runs reuse it. `pilot/` is gitignored and can be deleted to start from an empty database. Wait for `Mock checkout ready` (1–3 minutes) and copy the printed `http://<lan-ip>:3001/cobro/…` link. Each run creates a fresh Request with an empty payment history and a full 24-hour expiry. Ctrl+C stops both servers.

Per phone:

1. Send the link to the test phone over WhatsApp and note the chat preview. Only the title is expected; the page has no preview tags.
2. Tap the link. Pass if it opens signed out, without asking for a phone number, showing the requester, `$250.00` total, `$0.00` paid, `$250.00` remaining and the test-mode banner. The **Usar un código QR** button must still be there; a QR shown before tapping means the preview created a payment attempt.
3. Tap **Usar un código QR** and check the QR, the exact amount and the bank reference.
4. Tap **Guardar QR para pagar** and record where the image landed: Photos/Gallery, Files/Downloads, or nowhere. If it does not save, long-press the image; if that also fails, open the link in the phone browser. Record which method worked.
5. Close WhatsApp's browser and reopen the link from the chat. The same reference and `Esperando tu pago` must show, with no second QR.
6. Do not import the image into a bank app.

| Case                | Device / OS | WhatsApp version | Preview | Signed-out launch | One QR | Save method / result | Same reference on reload | Result                | Observation |
| ------------------- | ----------- | ---------------- | ------- | ----------------- | ------ | -------------------- | ------------------------ | --------------------- | ----------- |
| `PILOT-MOCK-IOS-01` |             |                  |         |                   |        |                      |                          | pass / fail / blocked |             |
| `PILOT-MOCK-AND-01` |             |                  |         |                   |        |                      |                          | pass / fail / blocked |             |

Record the launcher's Request ID and the sanitized observations on [#59](https://github.com/Yoggan/cozi/issues/59). Keep links, QR images and phone details in the approved private evidence location, as with the real-bank cases.

## Provider finality

Cozi requests a 600-second QR expiry. Pey documents that a fixed-amount QR can receive multiple transfers while valid. Each payment has a distinct `transactionId`. The QR identifier (IDC) is the creation response's `id`, the history lookup's path parameter and `codiQrId` in the `codi.qr.payment_received` webhook. The history lists transfer statuses `PENDING` and `PAID`. The public API documents no QR-scoped terminal lookup, event or cancellation operation that establishes when a saved copy cannot settle. An empty history or a 404 gives no such proof. [QR creation](https://docs.pey.mx/docs/api/create-qr/) · [QR webhook](https://docs.pey.mx/docs/webhooks/codi/qr/) · [QR history](https://docs.pey.mx/docs/api/get-co-di-qr-transactions/)

The maintainer or an authorized provider contact should obtain a written Pey answer for the exact Cozi QR configuration and the supported bank scope. Capture the API revision, a private reference to the answer and the fields Cozi can consume. Use approved provider fixtures or redacted existing records for bank-side evidence of failure cases. A review-only observation can show that one bank offered or refused payment in that session. A guarantee across the supported path needs provider evidence.

| Case                                                                                  | Evidence needed                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Same saved image reused after the first payment, or opened by two payers concurrently | Identify a provider-enforced single-use option or an equivalent guarantee that at most one authorization can settle, including overlapping approvals and copied images. Verify it for the exact issued QR configuration. A distinct second transaction is a release failure, even if Cozi records it as a duplicate and counts the obligation once.                                                                |
| Expiry with an unused image or a bank review opened before expiry                     | Identify the authoritative expiry clock and event, whether a bank can authorize after expiry from an already-open review, and the window during which previously authorized payments can still settle. Capture a provider-backed signal and effective time for when the QR can no longer settle.                                                                                                                   |
| Cancellation while an image has already been saved or imported                        | Identify whether Pey offers a supported void operation for that QR. Capture the response, its effective time, whether in-flight authorizations can settle after it, and where to verify terminal closure. If there is no cancel operation, establish what final evidence can safely close an outstanding QR.                                                                                                       |
| Late or out-of-order settlement                                                       | Correlate one QR with bank authorization time, provider transaction and `datePaid`, webhook delivery time, lookup status and Cozi's application time. Distinguish delayed delivery about an earlier settlement from settlement that actually occurs after expiry or cancellation. Obtain the provider's completeness guarantee or final reconciliation window before using closure to release or replace anything. |

## Release decision

Keep `COZI_GUEST_CHECKOUT_LIVE` unset or false until the intended live path passes the relevant device and settlement cases and has a verified control against multiple transfers for the same obligation. Pey's published reuse behavior fails that criterion for the current QR configuration. A successful first payment, a shorter expiry or a hidden checkout QR leaves a saved copy in circulation.

- [#56](https://github.com/Yoggan/cozi/issues/56): For a published QR, keep the abandoned Share reserved until the previous attempt has settled or affirmative provider evidence proves it cannot settle. A local timer, an empty lookup or a generic failed/expired status is insufficient.
- [#57](https://github.com/Yoggan/cozi/issues/57): Keep a stopped Request reconciling while a published attempt can settle. Count confirmed late arrivals before finalizing. Calculate the replacement from the final unpaid balance only after outstanding attempts are resolved.
- Record the supported device and bank results, the provider guarantee and the resulting gate decision on [#59](https://github.com/Yoggan/cozi/issues/59). Keep the issue open while the required evidence is outstanding.

## No-money regression checks

From the repository root, run the backend harness and the checkout component tests. The backend harness uses mock mode and stubbed provider calls for live-shaped cases. These checks cover Cozi's attempt guard, settlement, release and closure logic, and the checkout states shown to guests.

```sh
pnpm --filter @cozi/backend exec vitest run convex/guestCheckout.e2e.test.ts convex/requestSplit.release.e2e.test.ts convex/requestClosure.e2e.test.ts convex/guestPush.e2e.test.ts convex/pey/codi.e2e.test.ts
pnpm --filter @cozi/web exec node --import tsx --test src/components/guest-checkout.test.tsx
```
