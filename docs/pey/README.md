# Pey Integration — Internal Documentation

Internal reference for **Pey** (`https://api.pey.mx`, docs at `https://docs.pey.mx`, portal at `https://portal.pey.mx/developers`), Cozi's CoDi® / payment-link provider in Mexico.

> **API Version:** `2026-10-20` · **Support Contact:** Ramón Orraca (`ramon@pey.mx`)

## Index

- [API Reference](./api-reference.md) — All 11 REST endpoints, request/response schemas, pagination, status codes, and shared types (`BankAccount`, `TransactionObject`, `AmountBreakdown`, `MetadataResponse`).
- [Webhooks](./webhooks.md) — Standard Webhooks signature verification (`whsec_...`) and all 4 event payloads (`bank.account.updated`, `codi.qr.payment_received`, `codi.pn.payment_received`, `payment_link.status_updated`).
- [Brand Assets & CoDi QR Rendering](./brand-assets.md) — Official logo/animation URLs and how to render scannable CoDi QR codes from `qrString`.
- [Manual Testing](./manual-testing.md) — Testing a real transfer between two accounts on the nightly APK, and the mock-mode alternative.
- [WhatsApp CoDi QR pilot](./whatsapp-qr-pilot.md) — Device matrix, provider evidence, and release criteria for guest Cobrar.

---

## Environments & Authentication

| Environment | Base URL             |
| :---------- | :------------------- |
| Production  | `https://api.pey.mx` |

- **Authentication:** HTTP Bearer token in every request:
  ```http
  Authorization: Bearer <PEY_API_KEY>
  Content-Type: application/json
  ```
- **API Keys** are created in the **Developers** section of the Pey portal (`https://portal.pey.mx/developers` / `portal.mipey.mx`).
- Each API key can be linked to **one `codi` payout account** (Mexican CLABE) and **one `stripe` payout account** (cards, Apple Pay, Google Pay) at the same time. At least one is required to create an API key.
- Each API key can have **only one webhook URL** configured.

---

## Testing in Production (Official Recommendation)

Pey recommends testing directly in **production** with tiny amounts like **`$0.01 MXN`** so you exercise real Mexican banks, real CoDi® push notifications, and real webhooks. (A dedicated sandbox environment is planned.)

### Instant-Activation Test CLABE

Normally, registering a Mexican CLABE for CoDi takes **up to 5 business days** with Banxico. While waiting for a real CLABE to activate, Pey provides an official test CLABE that activates **immediately**:

- **CLABE:** `012180015826225713`
- **Account Holder Name:** `Ramón Orraca Lascurain`
- **Warning:** Payments sent to this CLABE are **not refunded** — only test with `$0.01 MXN`.

---

## Cozi Environment Variables

Configured in Convex (`pnpm --filter @cozi/backend exec convex env set <KEY> <VALUE>`) and mirrored in `packages/backend/.env.local` (gitignored):

| Variable                           | Required  | Description                                                                                                                                                                    |
| :--------------------------------- | :-------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PEY_API_KEY`                      | Live mode | Bearer API key from `https://portal.pey.mx/developers` (`sk_live_...`).                                                                                                        |
| `PEY_WEBHOOK_SECRET`               | Webhooks  | Standard Webhooks signing secret (`whsec_...`).                                                                                                                                |
| `PEY_API_BASE_URL`                 | Optional  | Defaults to `https://api.pey.mx`.                                                                                                                                              |
| `PEY_MODE`                         | Optional  | Set `mock` to force local mock mode, or `live` to require `PEY_API_KEY`. If unset, defaults to live when `PEY_API_KEY` is present and mock otherwise.                          |
| `CLABE_FINGERPRINT_SECRET`         | Live mode | Secret used for the HMAC-SHA256 fingerprint of a CLABE. Without it, linking a CLABE fails closed. Configured in the dev and prod deployments.                                  |
| `COZI_BILLING_PEY_BANK_ACCOUNT_ID` | Optional  | Pey bank-account id of Cozi's own CLABE. It receives monthly "Cozi negocios" invoice charges and, when set, the $0.01 CLABE ownership checks. See [billing.md](../billing.md). |

---

## Where Pey Lives in Cozi

- **Convex backend (`packages/backend/convex/`):**
  - `pey/client.ts` — HTTP client (`api.pey.mx`) + dev mock mode.
  - `pey/types.ts` — Raw API & normalized domain types.
  - `pey/actions.ts` — Public actions: `linkBankAccount`, `startBankOwnershipCheck`, `confirmBankOwnershipPayment`, `refreshBankAccount`, `createCodiCharge`, `createPaymentLink`, `refreshPayment`.
  - `pey/mutations.ts` — Idempotent settlement (`beginPayment`, `attachProvider`, `applyProviderStatus`, `saveBankAccount`, `updateBankAccountStatus`, `ingestWebhookEvent`).
  - `pey/ownership.ts` — $0.01 CLABE ownership checks, dispute/support resolution and the fingerprint backfill.
  - `pey/queries.ts` — Internal authorization & lookup queries.
  - `pey/webhook.ts` — Standard Webhooks HMAC-SHA256 verification & payload parser.
  - `lib/clabeOwnership.ts` — CLABE normalization, comparison and HMAC fingerprint (pure).
  - `lib/bankOwnership.ts` — Disable/claim/freeze helpers shared by checks and alerts.
  - `securityAlerts.ts` — In-app security alerts (`list`, `dismiss`, "No fui yo", "No lo reconozco").
  - `securityAlertEmail.ts` — Resend email for account-link/removal alerts.
  - `http.ts` — `POST /webhooks/pey` HTTP route.
- **Mobile app (`apps/native/`):**
  - `app/(app)/profile.tsx` — Linking CLABE/card and viewing bank accounts.
  - `app/bank-account-status.tsx` — Banxico 1–5 business day activation timeline & live status check.
  - `app/order/[publicId].tsx` — Generating payment links, paying, and reconciling payment status.

---

## Background Payment Reconciliation

The Convex cron checks pending and processing payments at least five minutes old. Every five minutes it can claim up to 20 attempts, with five first checks and five due retries reserved for each status. It issues up to four lookups at once with a 10-second timeout per request. It uses the same provider lookup as manual refresh and applies the shared settlement rules, including the reported transaction amount and payment time when available. Payment links are checked using the link's own status. The cron is disabled when the Pey client is in mock mode.

An attempt gets up to six lookups, with retry delays of 5 minutes, 15 minutes, 1 hour, 4 hours, and 12 hours. Five minutes after the last lookup, a still-open attempt becomes a support issue. The cron never creates a charge or expires a payment based on age alone.

In the Convex dashboard, run the internal query `pey/queries:listReconciliationIssues` with `{"paginationOpts":{"cursor":null,"numItems":50}}`. Use the returned `continueCursor` to see more. The list includes payment and order IDs, method, local status, attempt count, and the reason for review.

- `missing_reference` means there was no stored Pey reference usable by the status lookup.
- `mock_reference` means the stored reference came from a development mock.
- `retry_limit` means the payment remained open after the lookup budget was used, whether Pey returned a nonterminal status or a lookup failed.

Use the payment and order IDs to investigate the existing attempt before taking action. A terminal provider update clears the issue, including when a signed webhook arrives late. Attaching provider references also clears the issue and makes the attempt eligible for reconciliation again.

## Guest Checkout: Live Pilot Gaps

A public Request is an unassigned personal Request whose owner chose "Crear enlace para compartir" (`p2p:enablePublicCheckout`), so anyone with the `/cobro/<id>` link can pay it. The opt-in is separate from payer identity (no payer handle, phone or name is needed or stored), owner-only, one-way, and refused when an earlier attempt could still be paid: any QR with a Pey reference or any push, whatever its local status (a locally failed or expired one proves nothing), so the owner should check payment status or contact support before collecting the same amount again. Only a QR that never got a Pey reference was never shown, and the opt-in closes it in the same transaction. Unassigned Requests that never opt in, including every legacy one, have no public checkout and keep the ordinary owner renewal rules. A public Request allows one payable attempt at a time. While an attempt may still settle, Cozi issues no replacement, renewal or second charge, for the guest or the owner, and tells both to wait instead of renewing or paying again. Only a confirmed payment moves it. Cozi's own never-published QR (no Pey reference, so its code was never shown to anyone) is the one thing it closes itself, and a QR whose creation response never arrived can be retried.

### Equal shares (`requestSplit`)

The requester can split an unassigned Request into 2 to 12 equal shares (`requestSplit:configureEqualSplit`, at least $10 MXN each; the remainder goes one centavo each to the first shares). It makes the Request public in the same step and is refused, like the opt-in, when an earlier whole-total attempt may still be paid. Terms can change until the first claim. A split Request (`splitRole: "parent"`) and its claimed shares (`"share"`) have no whole-total charge: `beginPayment` refuses them, the owner and full guest checkout paths refuse them, and only the guest share path (`createGuestShareCharge`) may charge a share, with the same receiving-account rules and attempt finality as a whole Request.

Guests see available amounts before any phone is asked for. After they confirm an amount and verify their phone (`verifyAndClaim`), one mutation claims a matching share and opens its own payment order; the same phone on another device recovers that share, never a second one. Only a Request-scoped SHA-256 of the phone is stored, and the device session token is the only way to read the claim (`getShare`). The Request shows confirmed money apart from reserved and confirming shares, and nobody is identified. It is `paid` only when every share is confirmed.

Abandoned shares reopen only on affirmative evidence that the old claim cannot settle (`lib/shareRelease.ts`, applied when someone claims and mirrored in the guest and requester views). Today that means a claim whose every attempt is a CoDi QR that never got a Pey reference (nobody ever saw a code), after 30 idle minutes; the attempt is closed with the release and `attachProvider` ignores it afterwards. A published QR is never released by time, a lapsed local expiry, a failed/expired report or an empty lookup, because Pey documents no closure signal for CoDi QRs: that stays unavailable until provider proof exists. Only `PEY_MODE=mock` can record a simulated closure (`requestSplit:simulateProviderClosure`). A released claim keeps its history, its sessions read nothing and open no payment, and money that still arrives for it is marked `succeeded_after_release` for support and never counts toward the Request.

A guest whose share is paid sees "Tu parte está pagada" and may choose "Pagar otra parte" (`requestSplit:claimAnotherShare`). The screen states what they already paid and the extra amount, and the mutation re-checks both. Each confirmation carries a client operation key, and a phone with an unpaid claim resumes it, so a retry or reload never takes another share.

### Stopping collection and replacing a Request (`requestClosure`)

The requester can stop collecting a split Request even after a partial payment (`requestClosure:stopCollecting`). In one transaction no new claim, "Pagar otra parte" or attempt can start (`reserveShare`, `getChargeContext` and `beginPayment` refuse), and every CoDi QR that never got a Pey reference is closed so it can never be published. Published attempts stay reconciling: a payment that settles meanwhile counts in the exact totals, and `lib/requestClosure.ts` closes the Request only when no attempt can settle. A published attempt counts as settled-out only with recorded provider closure (today only the `PEY_MODE=mock` simulation); a lapsed timer, a local expiry, a failed/expired report or an empty lookup never does, and no timer closes the Request. Finalizing freezes the confirmed amount and count, stores the unpaid balance and moves the stored status to the existing `cancelled`, keeping paid shares, payments and share orders untouched. The original link then reads "Cobro cerrado" with the confirmed share count. Money that arrives for an unpaid share only after finalization is a `succeeded_after_release` support exception and does not change the frozen totals. A fully paid Request is just paid, not closed.

`requestClosure:createReplacement` is an explicit, idempotent action available only once the closure is final: it creates a new private Request for the final unpaid balance, linked by `replacesOrderId`, where the requester sets corrected equal or custom shares. The old link stays closed. A published attempt with no provider evidence therefore blocks replacement, and that gap is the same one the release rules above already document.

There is no SMS vendor. The only verification adapter is a deterministic test one (code `000000`) enabled solely by `PEY_MODE=mock`. Anywhere else verification fails closed, so live split claims depend on [#54](https://github.com/Yoggan/cozi/issues/54).

### Guest bank notification (CoDi push, #60)

When a guest cannot import the QR, they may explicitly ask their bank for a CoDi notification (`pey/actions:createGuestPushCharge` for a full payment, `createGuestSharePushCharge` for a claimed share). The option asks for the number enrolled in CoDi and requires explicit opt-in. A split guest can choose the number they verified in the current page or enter a different CoDi-enrolled number. After a reload, the guest can enter the number manually. The verified number is held in page memory, and the claim keeps only the Request-scoped hash. A per-number limit (3 per 10 minutes, keyed by that hash) stops repeated notifications.

- **One payable attempt, any method.** A QR and a notification share the same attempt rules (`beginPayment`), so they race safely: the second concurrent request reuses the first attempt or is refused, never a second charge. A published QR cannot switch to a notification, and a notification cannot switch to a QR, on a lapsed local timer, an empty lookup, a failed/expired report, or any other undocumented signal. The guest is told why, and nothing new is charged. The requester's own push is never shown to a guest as theirs or reused (`payments.guestNotification` marks only a guest's own opt-in).
- **Status.** The guest sees what to do (approve in the bank app, compare amount and reference), then waiting, confirming and confirmed. Once its window lapses locally it shows as an earlier attempt that may still be approved.
- **Fail-closed live.** `guestPushEnabled()` is true only under `PEY_MODE=mock`. No environment flag enables it against the real provider, and the checkout never offers or shows a notification there. Turning it on needs real-bank validation of delivery, approval, expiry and provider-backed settlement finality first (unmet; see the PR for #60).

Keep `COZI_GUEST_CHECKOUT_LIVE` unset or false for live collections until the [pilot release criteria](./whatsapp-qr-pilot.md#release-decision) are met. Pey documents that [a saved QR can receive multiple payments before it expires](https://docs.pey.mx/docs/webhooks/codi/qr/), including fixed-amount QRs. Cozi's attempt guard prevents minting a second QR while the first is unresolved. The bank can still process a second transfer using the same saved image. `PEY_MODE=mock` is the only guest mock: a missing `PEY_API_KEY` never turns the flag into a stub.

These Pey behaviors are undocumented and must be answered before the pilot trusts them. Until then an attempt that never pays stays unresolved and surfaces as a reconciliation issue (`pey/queries:listReconciliationIssues`) for support, with no timer that releases it:

- Whether CoDi QR or push sends failed or expired events, and what they mean. Cozi ignores them for public Requests, whatever identifier matched (including the Request reference alone).
- Whether the QR transaction history can say a QR is no longer payable. An empty history means unpaid, not closed.
- Whether a 4xx from `POST /codi/pn` or `/codi/qr` guarantees nothing was sent to the payer's bank. Cozi never treats it as proof for a public push.
- How long the bank accepts a payment after a QR's stated expiry and after a push's window, and whether a late payment is still deposited.
- A supported way to cancel or void an outstanding QR or push, which would let support close an attempt safely.
- What support should do with a payment that arrives after the Request was cancelled or expired.

## CLABE Ownership Check (microcobro de $0.01)

`codiStatus: "ACTIVE"` only says the CLABE is registered with CoDi; it does **not** prove that the person who linked it owns it. Without another control, anyone could route other people's payments into a CLABE they do not control (triangulation fraud).

A new CLABE therefore starts with `ownership: "pending"` and cannot receive money until it is confirmed. Confirmation is a real CoDi charge of **$0.01 MXN** that the person must pay _from the CLABE they captured_.

- **Destination.** If `COZI_BILLING_PEY_BANK_ACCOUNT_ID` is set, the check passes it as `bankAccountId` (same account that receives "Cozi negocios" invoices). If it is not set, the charge is sent without `bankAccountId`: Pey deposits it into the CoDi account linked to the API key, which is Cozi's. The check never fails for a missing billing account id.
- **Method.** Push CoDi by default to the profile phone (or a typed phone). If the push does not arrive, the person can request the QR. `POST /codi/qr` and `POST /codi/pn` carry `externalMetadata: { purpose: "clabe_ownership", checkId }`; it comes back in the payment's `metadata.externalMetadata`. The `numRef` sent to Pey is stored on the attempt, so a webhook without `externalMetadata` is still resolved by `numRef` or by the Pey reference.
- **One live charge per method.** `startBankOwnershipCheck` reuses the published attempt of the requested method while its window is open (15 min for push, 10 min for QR). A push whose send was ambiguous (no Pey reference) keeps the window blocked: a retry answers "Ya te enviamos un aviso. Espera N minutos o usa el QR" instead of creating a second charge. The pending row is written inside the mutation before calling Pey, so two simultaneous taps serialize.
- **Changing method.** Switching push ↔ QR never abandons the published attempt: it can still be paid. A matching payment to **any** non-terminal attempt of the account (even one already `abandoned`, while the account is still `pending`) confirms the account and closes every other live attempt. A mismatch adds one failed attempt per attempt.
- **Settlement.** The payer's real CLABE arrives in `metadata.clabe` of `codi.qr.payment_received`, `codi.pn.payment_received` and `GET /transaction/codi/qr/:id`. Cozi compares it with the CLABE of the account (`GET /bank-account/:id`) through `clabeMatches` (normalizes to 18 digits). Only a **successful** payment of **exactly 1 centavo** with a payer CLABE can confirm. "Ya pagué" checks every live attempt: transaction id, QR history or `GET /transaction/bank-account/:id` for push (never the QR endpoint with a push id).
- **Outcomes.** Match → `ownership: "confirmed"` (and the account may receive). Mismatch → the attempt is `mismatched` and the account accumulates a failed attempt. The third failure sets `ownership: "rejected"` and the account must be captured again. Pending, rejected, disabled, removed and frozen accounts never receive. Legacy accounts (`ownership` absent) are treated as already confirmed and keep receiving; only the backfill adds their fingerprint.
- **Paths.** (1) the signed webhook in `convex/http.ts`, resolved **before** the normal payment reconciliation. It answers 500 when Pey cannot be queried or the mutation fails, so Pey retries; deterministic outcomes (match, mismatch, unknown, missing payer CLABE, wrong amount) answer 200 and are never retried. (2) `pey.actions.confirmBankOwnershipPayment` ("ya pagué"), which asks Pey and applies the same result.
- **Unresolved payments.** A successful-looking payment without a verified 1-cent amount or without the payer CLABE is recorded on the attempt (`unresolvedPaymentAt` and reason) and listed for support with `pey/ownership:listUnresolvedOwnershipPayments` (paginated). It never silently confirms.
- **Idempotency.** Webhook deliveries are deduplicated by event id in `peyWebhookEvents`, and `settleOwnershipCheck` only acts in the transaction that settles the attempt. Two different event ids for the same payment, or a webhook racing "ya pagué", cannot confirm twice or add two failures.
- **Mock.** With `PEY_MODE=mock` the microcobro is approved without calling Pey. The fingerprint uses a fixed test secret when `CLABE_FINGERPRINT_SECRET` is absent.

### Privacy

The full CLABE only exists in the action's memory. Convex stores the masked account and `clabeFingerprint` (HMAC-SHA256 of the 18 digits, keyed with `CLABE_FINGERPRINT_SECRET`). The payer's CLABE from the webhook is only compared and never stored or logged. In live mode, a missing `CLABE_FINGERPRINT_SECRET` makes linking fail closed.

### Disputes: who gets the CLABE

When a CLABE is confirmed, `claimClabeFingerprint` looks for other active accounts with the same fingerprint that belong to **other users**. Those lose the account: they are marked `disabled` with `removedReason: "claimed_elsewhere"`, their default account is recalculated and their unpublished payment attempts (a QR with no Pey reference) are closed. Accounts already removed or frozen are skipped, so a second alert is never created for the same removal. Published CoDi QRs and pushes cannot be cancelled because Pey exposes no cancellation API; they keep reconciling and are a support matter. The losing profile gets an in-app alert ("No lo reconozco", email and push). The winning account is not required to have been first; proving ownership wins.

`linkBankAccount` no longer blocks a CLABE just because another profile registered it first (Pey returns a new bank-account id for every registration of the same CLABE). The old `by_pey_account` check still covers retries with the same provider id. Removed and frozen rows are never reused as "already linked": the real owner gets a new row, verifies it and the claim rule applies.

### Freezing a CLABE and support cases

- **"No fui yo"** on the account-linked alert: removes and blocks **only the account of the person who taps the button**, opens a `clabeSupportCases` row and revokes that user's other Better Auth sessions (the current one stays). It does **not** freeze the fingerprint: confirmed accounts of other profiles with the same CLABE keep receiving.
- **"No lo reconozco"** on the account-removed alert: keeps that user's account removed and blocked and opens a case. It does **not** freeze the fingerprint for everyone either.
- **Open case = link block.** While a case is open, nobody new can link or verify that CLABE (the fingerprint is reserved for the dispute). Receiving is not blocked: the confirmed account of the other profile keeps receiving. `linkBankAccount` answers the same generic linking error as any failed link (`No pudimos vincular esta cuenta…`) so it does not reveal the dispute; a user who already has that account in their profile still gets their existing row.
- **Counterpart.** If a confirmed account of another user has the same fingerprint, the open case records that user as the counterpart (`claimantUserId` when the reporter's account is the suspect one, `disputedUserId` when the reporter was removed). If there is none, the case has a single party and decisions that require the absent party are rejected.
- **Support freezes for everyone.** From a case, support runs `pey/ownership:freezeClabeForEveryone '{"caseId":"<id>"}'`. It disables every account with that fingerprint and sends each affected owner an `account_removed` alert in the app, push and email (once per account). The case stays open for the final decision.
- **Resolution.** Support resolves from the Convex dashboard with the internal action `pey/ownership:resolveClabeSupportCase`:

```json
{ "caseId": "<clabeSupportCases id>", "decision": "claimant" }
```

`decision` is `"claimant"`, `"disputed"` or `"none"`. Granting it to a party reactivates **all** of that user's accounts with the fingerprint (`ownership: "confirmed"`); an account is `verified` only when Pey reports it `ACTIVE` (`GET /bank-account/:id`), otherwise its status follows Pey (pending/rejected/disabled). The freeze is released. `"none"` leaves the involved accounts removed but releases the fingerprint so the real owner can link and verify it again. All open cases for the fingerprint are resolved together; `resolvedBy` is an optional free-form note.

- **Sessions.** "No fui yo" revokes the other Better Auth sessions but Convex JWTs already issued to those sessions stay valid until they expire (15 minutes by default). The account block is immediate; the token expiry is the backstop.

### Backfill of legacy fingerprints

Legacy CLABE accounts have no fingerprint until the backfill runs. It pages `bankAccounts`, reads each CLABE from `GET /bank-account/:id`, stores only the fingerprint and re-schedules itself until done. It is idempotent and skips rows that already have a fingerprint:

```bash
pnpm --filter @cozi/backend exec convex run pey/ownership:backfillClabeFingerprints
```

Run it once after deploying the schema. Until an account is backfilled, another profile cannot be detected as sharing that CLABE, but the account keeps receiving as before.

After storing a fingerprint, the backfill applies the same rules as a new link: if the fingerprint is frozen globally the account is removed as `frozen`; if another profile already has a `confirmed` account with that fingerprint, the inherited account loses (`claimed_elsewhere`) and its owner gets the `account_removed` alert. The action returns `failedBankAccountIds` and reports `done: false` when any account could not be read from Pey, so a partial run is visible instead of looking clean.

### API for the apps

`users.listBankAccounts` and `businesses.listBankAccounts` (both built on `summarizeAccounts`) include, per account:

```ts
ownershipCheck: {
  checkId: Id<"bankOwnershipChecks">;
  method: "codi_qr" | "codi_push";
  status: "pending";
  qrString: string | null;
  qrImageUrl: string | null;
  deepLink: string | null;
  expiresAt: number | null;
} | null
```

It is the most recent live attempt of the account, so opening the screen resumes the same microcobro without creating another one. `frozen` is `true` when `removedReason === "frozen"`. A removed or frozen account is listed with `removedReason`/`frozen` and `canActivate: false`.

Behavior changes for the clients:

- `linkBankAccount` answers the generic `No pudimos vincular esta cuenta. Revisa los datos o contacta a soporte.` for a blocked or disputed CLABE unless the user already has that account in their profile.
- `startBankOwnershipCheck` may answer `Ya te enviamos un aviso. Espera N minutos o usa el QR.` while an ambiguous push is still inside its window, and `No podemos comprobar esta cuenta en este momento. Contacta a soporte.` while a support case is open. A published attempt of the same method is returned with `reused: true`.
- `confirmBankOwnershipPayment` reports `unresolvedPayment: true` when Pey showed a payment that could not be verified (amount ≠ 1 cent or missing payer CLABE); it never confirms it.
- "No fui yo" and "No lo reconozco" still return `{ ok, supportCaseId, sessionsRevoked }`; `frozen` is now `false` because the fingerprint is not frozen globally. Only support can freeze it for everyone.

### Alerts API

Security alerts live in `securityAlerts` and are available to both apps:

- `securityAlerts.list` — the caller's non-dismissed alerts, newest first (dismissed rows are skipped while scanning, so they cannot hide pending alerts), with `kind` (`account_linked` / `account_removed`), `masked`, `handled`, `removedReason`, `frozen`, `ownership`, Spanish `title`/`body` and `actionLabel`.
- `securityAlerts.dismiss` — hides an alert in the app only. It does not cancel the push or the email of a security alert.
- `securityAlerts.markAccountLinkedNotMe` — "No fui yo".
- `securityAlerts.markAccountRemovedNotRecognized` — "No lo reconozco".

Every function derives the user from the identity; nobody can read or act on another user's alerts.

The security alert email uses `PASSWORD_RESET_EMAIL_FROM` as sender and falls back to `WAITLIST_EMAIL_FROM`; when neither is configured it logs a warning and skips the email (the in-app alert and push still go out).

## Changelog Highlights

- **Bank Accounts API**: Added `POST /bank-account`, `GET /bank-account/:id`, the `bank.account.updated` webhook, and optional `bankAccountId` on `POST /codi/qr` and `POST /codi/pn`.
  - When `bankAccountId` is passed, CoDi funds settle into that registered bank account (must be `ACTIVE`). When omitted, funds settle into the default CoDi payout account linked to the API key.
  - `codi.qr.payment_received` and `codi.pn.payment_received` include `bankAccountId` when one was specified at creation time.
  - `GET /transaction/bank-account/:id` lists only CoDi transactions and includes `externalMetadata`.

---

## Inventory Reservations & Legacy In-Flight Holds

- **Reservation at checkout:** When a business order becomes payable (`beginPayment`), tracked products (`stock !== undefined`) increment `products.reservedStock` atomically and record `payments.reservedItems`. Untracked products (`stock === undefined`) are omitted and remain unlimited.
- **Consumption & release via canonical reconciliation:** All inventory transitions run inside the shared transactional `settlePayment` path (`closeInventoryReservation` stamps `payments.reservationClosedAt` so each reservation is closed at most once).
  - Expiring CoDi QRs are reconciled by the canonical `reconciliation.ts` / `paymentLookup.ts` / `reconcilePayments` / `applyProviderStatus` pipeline with no separate per-payment polling loop.
  - Unpublished QR/link attempts expire after 2 minutes; unpublished `codi_push` attempts with ambiguous provider errors (network/429/5xx) release after 15 minutes (`UNPUBLISHED_PUSH_PAYMENT_MS`), while definitive 4xx rejections release immediately (business orders only; a public Request never releases on an HTTP code).
- **Late confirmation after release (`succeeded_after_release`):** If Pey confirms `succeeded` after a tracked reservation was already released and the order is still unpaid, `settlePayment` preserves the confirmed payment (`status: "succeeded"`) and records `settlementException: "succeeded_after_release"` on both `payments` and `orders`. New checkout attempts and cancellation are blocked until reviewed (or cleared if Pey later reports `refunded`).
- **Legacy in-flight holds:** Payments created before reservations deployed have `reservedItems === undefined`. On settlement, `reconcileOrderInventoryOnSettlement` consumes any active reservations held by newer attempts on the same order first, then deducts any remaining unreserved tracked quantities (including products that enabled stock tracking mid-checkout) clamped to `reservedStock` so unrelated orders' holds are never violated.
