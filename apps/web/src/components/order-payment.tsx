import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { DEFAULT_EXPIRY_MINUTES } from "@cozi/backend/convex/lib/expiry";
import { buttonVariants } from "@cozi/ui/components/button";
import { useAction, useMutation } from "convex/react";
import { merchantQr } from "@cozi/backend/convex/lib/merchantQr";
import type { FunctionReturnType } from "convex/server";
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Field, Form, field } from "@/components/cozi";
import { payable } from "@/lib/cozi";

type Order = NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;

export function useDeadline(deadline: number | null | undefined) {
  const [elapsedDeadline, setElapsedDeadline] = useState<number>();

  useEffect(() => {
    if (!deadline) {
      return;
    }

    const remaining = Math.max(0, deadline - Date.now());
    const timer = window.setTimeout(() => setElapsedDeadline(deadline), remaining);

    return () => window.clearTimeout(timer);
  }, [deadline]);

  return Boolean(deadline && elapsedDeadline === deadline);
}

/** An earlier attempt of a public Request may still settle: wait, keep checking, never renew. */
function UnresolvedAttempt({ paymentId }: { paymentId: Id<"payments"> }) {
  const refresh = useAction(api.pey.actions.refreshPayment);

  useEffect(() => {
    const timer = window.setInterval(
      () => void refresh({ paymentId }).catch(() => undefined),
      15_000,
    );

    return () => window.clearInterval(timer);
  }, [refresh, paymentId]);

  return (
    <section className="panel stack" role="status">
      <h2 className="section-title">Pago anterior por confirmar</h2>
      <p className="text-muted-foreground">
        Un pago de este cobro todavía podría confirmarse. No generes otro cobro ni pidas al pagador
        que pague de nuevo: seguimos revisando con Pey y aquí aparecerá la confirmación.
      </p>
      <p className="text-sm text-muted-foreground">
        Si pasa mucho tiempo sin confirmación, contacta a soporte de Cozi con el enlace de este
        cobro.
      </p>
      <Form
        className="stack"
        submit="Actualizar estado"
        variant="secondary"
        fallback="No pudimos actualizar el pago."
        onSubmit={async () => {
          await refresh({ paymentId });
        }}
      />
    </section>
  );
}

export default function OrderPayment({ order, status }: { order: Order; status: Order["status"] }) {
  const createCodi = useAction(api.pey.actions.createCodiCharge);
  const refresh = useAction(api.pey.actions.refreshPayment);
  const [method, setMethod] = useState<"qr" | "push" | "scan">("qr");
  const prepare = useMutation(api.orders.prepareMerchantQr);
  const [token, setToken] = useState<string>();
  const image = useMemo(() => (token ? codiQrImage(merchantQr(token), qrcode) : null), [token]);
  const orderExpired = status === "expired";
  const paymentExpired = useDeadline(order.payment?.expiresAt);
  const payment = paymentExpired ? null : order.payment;
  const open = payable(status);
  const qrString = open && !order.settlementException ? payment?.qrString : null;
  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);
  const qrImageUrl = generatedQr ?? payment?.qrImageUrl;

  const canRenew = orderExpired && order.direction === "in" && order.canRenew;

  if (order.settlementException) {
    return null;
  }

  if (order.unresolvedPaymentId && !(open && payment)) {
    return <UnresolvedAttempt paymentId={order.unresolvedPaymentId} />;
  }

  if (!open && !canRenew) {
    return null;
  }

  return (
    <section className="panel stack">
      <h2 className="section-title">Pago</h2>
      {canRenew && (
        <p className="text-muted-foreground">
          Este cobro venció. Renueva el cobro para seguir cobrando.
        </p>
      )}
      {open && payment ? (
        <>
          {qrImageUrl && (
            <figure className="space-y-2">
              <img
                src={qrImageUrl}
                alt="Código QR de CoDi para este pago"
                className="aspect-square w-full max-w-64 rounded-md bg-brand-foreground p-3"
              />
              <figcaption className="text-sm text-muted-foreground">
                Escanea el código desde tu app bancaria.
              </figcaption>
            </figure>
          )}
          {payment.deepLink && (
            <a href={payment.deepLink} className={buttonVariants({ variant: "secondary" })}>
              Abrir CoDi
            </a>
          )}
          {payment.method === "codi_push" && (
            <p className="text-muted-foreground">
              {order.direction === "out"
                ? "Abre la notificación de tu banco y autoriza el pago."
                : "Espera a que quien paga confirme la solicitud en su banco."}
            </p>
          )}
          {!(qrImageUrl || payment.deepLink) && payment.method !== "codi_push" && (
            <p className="text-muted-foreground">Estamos preparando el pago.</p>
          )}
          <Form
            className="stack"
            submit="Actualizar estado"
            variant="secondary"
            fallback="No pudimos actualizar el pago."
            onSubmit={async () => {
              const result = await refresh({ paymentId: payment.paymentId });

              if (result.status === "succeeded") {
                toast.success("Pago confirmado");
              } else if (result.status === "failed" || result.status === "expired") {
                toast.error("Este intento terminó. Puedes generar otro pago.");
              } else if (result.status === "refunded") {
                toast.info("Pago devuelto");
              } else {
                toast.info("El pago sigue pendiente");
              }
            }}
          />
        </>
      ) : (
        <>
          {method === "scan" && image && order.canScan ? (
            <figure className="stack">
              <img
                src={image}
                alt="QR Cozi del pedido"
                className="mx-auto aspect-square w-full max-w-64 rounded-md"
              />
              <figcaption>
                Tu cliente abre Cozi, toca Escanear y confirma el pago en su banco.
              </figcaption>
              <button
                type="button"
                className={buttonVariants({ variant: "secondary" })}
                onClick={() => setMethod("qr")}
              >
                Cambiar método
              </button>
            </figure>
          ) : (
            <Form
              className="stack"
              submit={
                method === "scan" ? "Mostrar QR Cozi" : canRenew ? "Renovar cobro" : "Preparar pago"
              }
              fallback="No pudimos preparar el pago. Intenta de nuevo."
              onSubmit={async (data) => {
                if (method === "scan") {
                  setToken(await prepare({ orderId: order.orderId }));

                  return;
                }

                await createCodi({
                  orderId: order.orderId,
                  method,
                  supportsQrString: true,
                  payerPhone: field(data, "phone") || undefined,
                  expiresInMinutes: canRenew ? DEFAULT_EXPIRY_MINUTES : undefined,
                });
              }}
            >
              <label className="field">
                Método de pago
                <select
                  className="field-control"
                  value={method}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMethod(value === "scan" ? "scan" : value === "push" ? "push" : "qr");
                  }}
                >
                  <option value="qr">Código QR de CoDi</option>
                  <option value="push">Notificación CoDi</option>
                  {order.canScan && <option value="scan">QR Cozi</option>}
                </select>
              </label>
              {method === "push" && (
                <Field
                  name="phone"
                  type="tel"
                  label="Celular de quien paga"
                  inputMode="tel"
                  pattern="[0-9]{10}"
                  maxLength={10}
                  required
                  hint="Escribe los 10 dígitos del número mexicano."
                />
              )}
            </Form>
          )}
        </>
      )}
    </section>
  );
}
