# Manual testing: a transfer between two accounts

How to send money from one Cozi account to another on a real phone and confirm both sides settle.

> **Regular transfers move real money.** The nightly APK points at production Convex. Pey has no sandbox. To test without money, use the [mock-mode tests](#no-money-alternative-mock-mode-tests).

## 1. Set up two accounts

1. Install the nightly APK ([nightly-releases.md](../nightly-releases.md)).
2. Create **account A** (payer) and **account B** (recipient). Use two phones, or one phone and switch with **Profile → Cuentas → Agregar cuenta** (open Profile from your avatar on Inicio).
3. Give both accounts a profile with a `@handle`. Without one, sending fails with "Completa tu perfil antes de enviar dinero" (`p2p.createTransfer`).

## 2. Link a CLABE on account B

On B, open **Profile → Cuentas para recibir → Agregar**, choose **CLABE**, and enter the CLABE and **Nombre del titular**. Pick one:

| CLABE                                                                | Activation                         | Where the money goes                 |
| :------------------------------------------------------------------- | :--------------------------------- | :----------------------------------- |
| A real CLABE you own                                                 | Up to 5 business days with Banxico | Really arrives in that account       |
| Pey test CLABE `012180015826225713`, holder `Ramón Orraca Lascurain` | Instant                            | Simulated in updated **Enviar** only |

Only a `verified` account can receive. Until B has one, A's charge fails with "Esa persona aún no puede recibir pagos". Track activation from the account row (`bank-account-status` screen).

## 3. Send and pay

With the updated backend and app, **Enviar** to the active, verified Pey test CLABE above ends at **Listo**. Check **Actividad → Pruebas** on both accounts. There is no order, bank request, receipt, refund or change to financial totals. If the account lacks its fingerprint, complete the CLABE fingerprint backfill first. Never approve a bank prompt for this test.

For a real transfer to your own CLABE, follow these steps.

Sends normally have a **$10 MXN minimum**. To test a **$0.01 MXN** send, set `COZI_ONE_CENT_TEST_PAIR` in the target Convex deployment to `<payer authUserId>:<recipient users document ID>`. Use a mobile build with support for the configured minimum. Only that sender and recipient pair gets the lower minimum. Remove the setting when you finish. Other flows and older deployments can still send real, non-refundable money to Pey.

1. On A, tap **Enviar** on Inicio, enter `@B` and the test amount, and confirm. The app opens the order, which expires 30 minutes after the first charge.
2. Pay with one of these:
   - **Código QR** (try this first): tap **Mostrar QR** and scan it from a CoDi-enabled bank app on another device.
   - **Al celular**: check **Celular de quien paga** (prefilled with A's phone), tap **Enviar cobro CoDi**, and approve the request in A's bank app.
3. Confirm the order shows **Pagado** on A and on B.

## Troubleshooting a payment that stays pending

- Tap **Ya pagué** on the order. It asks Pey for the current status right away (`pey.actions.refreshPayment`).
- Check that the webhook URL on [portal.pey.mx](https://portal.pey.mx/developers) is `https://<deployment>.convex.site/webhooks/pey`, and that the deployment has `PEY_WEBHOOK_SECRET`. Without the secret the route answers 503. See [webhooks.md](./webhooks.md).
- Wait. The reconciliation cron runs every 5 minutes and looks up payments at least 5 minutes old, so it settles a payment even when the webhook never arrives. See [Background Payment Reconciliation](./README.md#background-payment-reconciliation).
- Push is the less proven path. Push lookups reuse the QR transactions endpoint with the id from Pey's push response, and that response isn't documented. If push stays pending, retry with QR.

## No-money alternative: mock-mode tests

The backend e2e tests cover the same flow with no Pey calls:

```bash
pnpm --filter @cozi/backend exec vitest run convex/transactions.p2p.e2e.test.ts convex/pey/codi.e2e.test.ts
```

Mock mode is on when `PEY_MODE=mock`, or when `PEY_API_KEY` is unset and `PEY_MODE` isn't `live` (`isMockMode` in `pey/client.ts`). Mock lookups always return `succeeded` and the reconciliation cron is off, so these tests prove Cozi's settlement logic, not Pey.
