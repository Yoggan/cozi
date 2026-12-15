import { api } from "@cozi/backend/convex/_generated/api";
import type { CodiPresentation } from "@cozi/backend/convex/lib/codiPresentation";
import { codiPresentationAt } from "@cozi/backend/convex/lib/codiPresentationDeadline";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { DEFAULT_EXPIRY_MINUTES } from "@cozi/backend/convex/lib/expiry";
import { merchantQr } from "@cozi/backend/convex/lib/merchantQr";
import { buttonVariants } from "@cozi/ui/components/button";
import { useAction, useMutation } from "convex/react";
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

/** A payment that is out: what the payer can do with it, or that they must wait. */
export function PaymentPanel({
  state,
  deepLink,
  onCheck,
  direction,
}: {
  state: Extract<CodiPresentation, { kind: "active" | "confirming" }>;
  deepLink: string | null;
  onCheck: () => Promise<void>;
  direction?: Order["direction"];
}) {
  const pending = state.kind === "active" && !state.processing ? state : null;
  const qrString = pending?.qrString;
  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);
  const qrImageUrl = generatedQr ?? pending?.qrImageUrl;
  const link = pending && deepLink;

  return (
    <section className="panel stack">
      <h2 className="section-title">
        {state.kind === "confirming" ? "Pago anterior por confirmar" : "Pago"}
      </h2>
      {/* Always mounted, so a screen reader announces the change when the QR goes away. */}
      <div role="status" className="space-y-2 empty:sr-only">
        {state.kind === "confirming" ? (
          <>
            <p className="text-muted-foreground">
              Un pago de este cobro todavía podría confirmarse. No generes otro cobro ni pidas que
              paguen de nuevo: seguimos revisando con Pey y aquí aparecerá la confirmación.
            </p>
            <p className="text-sm text-muted-foreground">
              Si pasa mucho tiempo sin confirmación, contacta a soporte de Cozi.
            </p>
          </>
        ) : (
          state.processing && (
            <>
              <p className="font-semibold">Confirmando pago</p>
              <p className="text-muted-foreground">
                Espera la confirmación del banco antes de volver a pagar.
              </p>
            </>
          )
        )}
      </div>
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
      {link && (
        <a href={link} className={buttonVariants({ variant: "secondary" })}>
          Abrir CoDi
        </a>
      )}
      {pending?.method === "codi_push" && (
        <p className="text-muted-foreground">
          {direction === "out"
            ? "Abre la notificación de tu banco y autoriza el pago."
            : direction === "in"
              ? "Espera a que quien paga confirme la solicitud en su banco."
              : "Confirma el cobro en la app bancaria de quien paga."}
        </p>
      )}
      {pending && !(qrImageUrl || link) && pending.method !== "codi_push" && (
        <p className="text-muted-foreground">Estamos preparando el pago.</p>
      )}
      <Form
        className="stack"
        submit="Verificar pago"
        variant="secondary"
        fallback="No pudimos verificar el pago. Intenta de nuevo."
        onSubmit={onCheck}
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
  const expiresAt = order.codi.kind === "active" ? order.codi.expiresAt : null;
  const elapsed = useDeadline(expiresAt);
  const state = codiPresentationAt(order.codi, elapsed && expiresAt ? expiresAt : 0);
  const waitingFor = state.kind === "confirming" ? state.paymentId : null;
  const canRenew = status === "expired" && order.direction === "in" && order.canRenew;

  // Late settlement can arrive after the screen opened: keep asking Pey while it is unresolved.
  useEffect(() => {
    if (!waitingFor) {
      return;
    }

    const timer = window.setInterval(
      () => void refresh({ paymentId: waitingFor }).catch(() => undefined),
      15_000,
    );

    return () => window.clearInterval(timer);
  }, [refresh, waitingFor]);

  const selectedMethod = method === "scan" && !order.canScan ? "qr" : method;

  if (order.settlementException) {
    return null;
  }

  if (state.kind === "active" || state.kind === "confirming") {
    return (
      <PaymentPanel
        state={state}
        deepLink={order.payment?.deepLink ?? null}
        direction={order.direction}
        onCheck={async () => {
          const result = await refresh({ paymentId: state.paymentId });

          if (result.status === "succeeded") {
            toast.success("Pago confirmado");
          } else if (result.status === "failed" || result.status === "expired") {
            toast.error("Este intento de pago terminó sin completarse.");
          } else if (result.status === "refunded") {
            toast.info("Pago devuelto");
          } else {
            toast.info("El pago sigue pendiente");
          }
        }}
      />
    );
  }

  if (!payable(status) && !canRenew) {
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
      {selectedMethod === "scan" && image && order.canScan ? (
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
            selectedMethod === "scan"
              ? "Mostrar QR Cozi"
              : canRenew
                ? "Renovar cobro"
                : "Preparar pago"
          }
          fallback="No pudimos preparar el pago. Intenta de nuevo."
          onSubmit={async (data) => {
            if (selectedMethod === "scan") {
              setToken(await prepare({ orderId: order.orderId }));

              return;
            }

            await createCodi({
              orderId: order.orderId,
              method: selectedMethod,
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
              value={selectedMethod}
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
          {selectedMethod === "push" && (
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
    </section>
  );
}
