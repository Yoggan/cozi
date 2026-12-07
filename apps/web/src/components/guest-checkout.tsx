import type { api } from "@cozi/backend/convex/_generated/api";
import { buttonVariants } from "@cozi/ui/components/button";
import type { FunctionReturnType } from "convex/server";

import { Amount, Avatar, Form } from "@/components/cozi";
import { GuestSplit } from "@/components/guest-split";
import type { SplitGuest } from "@/components/guest-split";
import {
  Notice,
  NotificationOptIn,
  NotificationStatus,
  QrPayment,
  Row,
} from "@/components/guest-payment";

export type GuestCheckoutData = NonNullable<
  FunctionReturnType<typeof api.guestCheckout.getCheckout>
>;

/** Variant C (Resumen y opciones): who asks, how much, what is confirmed, then how to pay. */
export function GuestCheckout({
  checkout,
  onStart,
  onNotify,
  onRefresh,
  split,
}: {
  checkout: GuestCheckoutData;
  onStart: () => Promise<void>;
  /** Explicit opt-in to a bank notification, with the number enrolled in CoDi. */
  onNotify: (phone: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  /** Present only for a Request collected in shares: the guest's own claim and actions. */
  split?: SplitGuest;
}) {
  const {
    requester,
    totalCents,
    confirmedCents,
    outstandingCents,
    state,
    attempt,
    unresolved,
    push,
  } = checkout;

  const share = split?.share;

  const shareHasPayment = Boolean(
    share && (share.state === "paid" || share.unresolved || share.attempt || share.push),
  );

  const showSplit =
    state === "open" ||
    (state !== "paid" && (shareHasPayment || (state === "closed" && Boolean(share))));

  return (
    <main id="contenido" className="page-narrow">
      <section className="panel stack" aria-labelledby="cobro-title">
        <div className="flex items-center gap-3">
          <Avatar name={requester.name} />
          <div className="min-w-0">
            <h1 id="cobro-title" className="break-words font-bold">
              {requester.name}
            </h1>
            <p className="text-sm text-muted-foreground">@{requester.handle} te cobra por Cozi</p>
          </div>
        </div>
        {checkout.note && <p className="break-words">{checkout.note}</p>}
        <dl className="grid gap-1 border-t border-dashed pt-3">
          <Row label="Total del cobro" cents={totalCents} />
          <Row label="Pagado" cents={confirmedCents} />
          <Row label="Falta por pagar" cents={outstandingCents} strong />
        </dl>
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-success"
            style={{ width: `${Math.round((confirmedCents / totalCents) * 100)}%` }}
          />
        </div>
        {checkout.isBillSplitRequest ? (
          <a
            className={buttonVariants({ variant: "secondary", className: "self-start" })}
            href={`cozi://cobro/${encodeURIComponent(checkout.publicId)}`}
          >
            Abrir en Cozi
          </a>
        ) : null}
      </section>

      {checkout.mock && state !== "paid" && (
        <p role="status" className="text-sm text-muted-foreground">
          Modo de pruebas: este cobro es de práctica y ningún banco puede pagarlo.
        </p>
      )}

      {state === "paid" && (
        <section className="panel stack" role="status">
          <h2 className="section-title">Cobro pagado</h2>
          <p className="text-muted-foreground">
            El pago de <Amount cents={totalCents} /> MXN quedó confirmado.
          </p>
          <a href="/#lista" className={buttonVariants({ variant: "secondary" })}>
            Haz tu primer cobro con Cozi
          </a>
        </section>
      )}

      {state === "closed" && !unresolved && checkout.closure && (
        <ClosedRequest requesterName={requester.name} closure={checkout.closure} />
      )}
      {state === "closed" && !unresolved && !checkout.closure && <Notice title="Cobro cerrado" />}
      {state === "expired" && !unresolved && !shareHasPayment && (
        <Notice
          title="Este cobro venció"
          text={
            checkout.split ? undefined : `Pídele a ${requester.name} un enlace nuevo para pagar.`
          }
        />
      )}
      {state === "unavailable" && !unresolved && !shareHasPayment && (
        <Notice
          title="Este cobro aún no puede recibir pagos"
          text={checkout.split ? undefined : `Avísale a ${requester.name} que no pudiste pagar.`}
        />
      )}

      {state !== "paid" && unresolved && !checkout.split && (
        <section className="panel stack" role="status">
          <h2 className="section-title">Estamos verificando un pago anterior</h2>
          <p className="text-muted-foreground">
            {checkout.unresolvedMethod === "codi_push"
              ? "Una notificación anterior a tu banco todavía podría aprobarse, así que no generamos otro código ni otra notificación, y no debes pagar de nuevo."
              : "Un intento de pago anterior todavía podría confirmarse, así que no generamos otro código ni debes pagar de nuevo."}{" "}
            Si ya pagaste, aquí aparecerá la confirmación en cuanto el banco la reporte; esta página
            se actualiza sola.
          </p>
          <p className="text-sm text-muted-foreground">
            Si pasa mucho tiempo sin confirmación, avísale a {requester.name} y conserva el
            comprobante de tu banco con la referencia {checkout.reference}.
          </p>
          <Form
            className="stack"
            submit="Revisar estado"
            variant="secondary"
            fallback="No pudimos revisar el pago. Intenta de nuevo."
            onSubmit={onRefresh}
          />
        </section>
      )}

      {checkout.split && split && showSplit && (
        <GuestSplit checkout={{ ...checkout, split: checkout.split }} guest={split} />
      )}

      {state === "open" && !attempt && !push && !unresolved && !checkout.split && (
        <section className="panel stack">
          <h2 className="section-title">Elige cómo pagar</h2>
          <p className="text-muted-foreground">
            Pagas desde la app de tu banco con CoDi. No necesitas cuenta de Cozi ni dar tu teléfono.
          </p>
          {checkout.live ? (
            <>
              <Form
                className="stack"
                submit="Usar un código QR"
                fallback="No pudimos generar el QR. Intenta de nuevo."
                onSubmit={onStart}
              />
              {checkout.pushAvailable && <NotificationOptIn key={totalCents} onSend={onNotify} />}
            </>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Los pagos desde este enlace aún no están disponibles. Intenta más tarde.
            </p>
          )}
        </section>
      )}

      {state === "open" && push && !checkout.split && (
        <NotificationStatus
          push={push}
          amountCents={outstandingCents}
          reference={checkout.reference}
          requesterName={requester.name}
          onRefresh={onRefresh}
        />
      )}

      {state === "open" && attempt && !checkout.split && (
        <QrPayment
          pushAvailable={checkout.pushAvailable}
          attempt={attempt}
          amountCents={outstandingCents}
          reference={checkout.reference}
          requesterName={requester.name}
          fileName={`cozi-cobro-${checkout.publicId.slice(0, 8)}.png`}
          onRefresh={onRefresh}
        />
      )}
    </main>
  );
}

/**
 * The requester stopped collecting. While payments already in progress are still being
 * confirmed this says so (nothing else is accepted); once none can settle it reads "Cobro
 * cerrado" with the confirmed share count.
 */
function ClosedRequest({
  requesterName,
  closure,
}: {
  requesterName: string;
  closure: NonNullable<GuestCheckoutData["closure"]>;
}) {
  const count = `${closure.confirmedCount} de ${closure.groupSize} partes pagadas`;

  return closure.final ? (
    <Notice
      title="Cobro cerrado"
      text={`${count}. ${requesterName} dejó de cobrar lo que faltaba. No pagues con este enlace.`}
    />
  ) : (
    <Notice
      title={`${requesterName} dejó de cobrar`}
      text={`${count}. Ya no se aceptan nuevas partes. Estamos confirmando los pagos que ya estaban en proceso; si ya pagaste, aquí aparecerá la confirmación.`}
    />
  );
}
