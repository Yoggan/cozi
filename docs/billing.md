# Cozi negocios: cobro mensual

El plan de negocios de Cozi se cobra **en atraso, una vez al mes**, con un cobro CoDi a la cuenta bancaria de Cozi. CoDi no permite que Cozi tome una comisión en línea (ver [ADR 0003](./adr/0003-codi-only-no-pey-payment-links.md)), así que el cobro es una operación separada de las ventas del negocio.

## Modelo

| Concepto               | Valor                                               | Dónde vive                                  |
| ---------------------- | --------------------------------------------------- | ------------------------------------------- |
| Pedidos gratis por mes | 30                                                  | `lib/billing.ts` → `BILLING_FREE_ORDERS`    |
| Precio por pedido      | MXN 1.00                                            | `BILLING_UNIT_AMOUNT_CENTS`                 |
| Tope mensual           | MXN 199.00, IVA incluido                            | `BILLING_CAP_CENTS`                         |
| Mes de facturación     | `America/Hermosillo` (UTC-7, sin horario de verano) | `BILLING_TIME_ZONE`                         |
| Vencimiento            | 10 días después de emitirse                         | `INVOICE_DUE_DAYS`                          |
| P2P                    | Gratis, nunca se cuenta                             | el conteo solo lee pedidos con `businessId` |

Monto = `min((pedidos pagados del mes − 30) × $1, $199)`. Un negocio con 30 pedidos o menos no recibe factura.

## Interruptor de cobro

`COZI_BILLING_ENABLED` es el interruptor del deployment y **viene apagado**: Cozi es gratis mientras crece. Con el interruptor apagado la corrida mensual no emite facturas, no marca vencidas, no agenda cobros y no llama a Pey; el panel de cobro no aparece en las apps. Las facturas que ya existan en el ambiente siguen legibles para consulta y soporte.

Para prenderlo:

```bash
pnpm --filter @cozi/backend exec convex env set COZI_BILLING_ENABLED true
```

## Flujo

1. **Conteo.** `billing/invoices.ts` cuenta los pedidos pagados del negocio en el mes con el índice `orders.by_business_paid_at`, en un rango de fechas. No hay tabla de contadores: una sola lectura por negocio y mes no se desfasa y no necesita migración.
2. **Emisión.** Un cron mensual (`crons.ts`, día 1 a las 16:00 UTC = 09:00 de Hermosillo) llama a `internal.billing.actions.runMonthlyInvoicing`, que factura el mes anterior negocio por negocio. Si la factura de ese negocio y ese mes ya existe, no hace nada: repetir la corrida no duplica.
3. **Cobro.** Después de emitir, la misma acción manda un push CoDi al celular del dueño si tiene teléfono. El dueño también puede pedir QR o reenviar el push desde el panel del negocio. El cobro entra a la cuenta configurada y se liquida por el webhook normal de Pey.
4. **Liquidación.** El pago vive en la tabla `payments` con `invoiceId` en vez de `orderId`, así que el webhook, la conciliación y el refresco manual usan el mismo camino que las ventas. Una factura pagada es terminal y un webhook repetido no la vuelve a cobrar ni la deshace.
5. **Vencimiento.** Un cron cada 6 horas marca como `overdue` las facturas pendientes que pasaron su fecha límite. **No se bloquea nada**: el negocio sigue vendiendo y cobrando con Cozi.

Estados: `pending → paid | overdue → paid`, y `void` para anular una factura emitida por error (una factura pagada no se anula).

## Configuración del deployment

| Variable                           | Requerida           | Qué es                                                                                                                                                |
| ---------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COZI_BILLING_ENABLED`             | Para cobrar         | `true` enciende el cobro mensual. Sin él (o con cualquier otro valor) todo queda dormido.                                                             |
| `COZI_BILLING_PEY_BANK_ACCOUNT_ID` | Para cobrar         | `id` de la cuenta CLABE de Cozi en Pey (la que devuelve `POST /bank-account`).                                                                        |
| `CLABE_FINGERPRINT_SECRET`         | Para vincular CLABE | Secreto del HMAC con el que se guarda la huella de una CLABE. Ya está configurado en dev y prod. Sin él, en modo live nadie puede vincular una CLABE. |

Sin `COZI_BILLING_PEY_BANK_ACCOUNT_ID`, o si Pey reporta la cuenta como no activa, el cobro mensual **no se genera para nadie**: la factura queda pendiente, se registra el motivo en `lastChargeError` y el error se escribe en los logs del deployment.

```bash
pnpm --filter @cozi/backend exec convex env set COZI_BILLING_ENABLED true
pnpm --filter @cozi/backend exec convex env set COZI_BILLING_PEY_BANK_ACCOUNT_ID ba_live_...
```

### Cuenta compartida con el microcobro de CLABE

La misma `COZI_BILLING_PEY_BANK_ACCOUNT_ID` es, **si está configurada**, el destino del microcobro de **$0.01** con el que Cozi comprueba que una CLABE nueva es de quien la vincula. Si la variable no está, ese microcobro se manda sin `bankAccountId` y Pey lo deposita en la cuenta CoDi por defecto de la API key (la de Cozi); el microcobro **no falla** por esta variable. Esto no cambia el cobro a negocios: una factura mensual sin cuenta configurada sigue sin generarse.

El microcobro usa `CLABE_FINGERPRINT_SECRET` para guardar solo la huella HMAC de la CLABE (nunca la CLABE completa) y compara la CLABE real del pagador que llega en el webhook. Ver [pey/README.md](./pey/README.md#clabe-ownership-check-microcobro-de-001).

## Lo que todavía no existe

- **CFDI / factura fiscal.** La tabla `businessInvoices` ya guarda `subtotalCents`, `ivaCents` (IVA incluido, desglosado) y los campos `rfc`, `legalName`, `facturaState`, `facturaUuid`, `facturaIssuedAt` para que una integración de facturación se cuelgue de una factura pagada. Hoy `facturaState` siempre es `none`.
- **Bloqueo por falta de pago.** Decisión de producto: en v1 una factura vencida solo se muestra, nunca detiene ventas.
- **Cobro automático sin el dueño.** CoDi push requiere que el dueño apruebe en su app bancaria; no hay domiciliación.
- **Reembolsos.** Si Pey reembolsa el cobro de una factura pagada, se registra en logs y la factura se queda como pagada: devolver el dinero es una decisión manual de soporte.
