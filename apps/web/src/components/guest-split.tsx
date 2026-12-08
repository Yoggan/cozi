import type { api } from "@cozi/backend/convex/_generated/api";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";

import { Amount, Field, Form, field } from "@/components/cozi";
import {
  Notice,
  NotificationOptIn,
  NotificationStatus,
  QrPayment,
  Row,
} from "@/components/guest-payment";

type Checkout = NonNullable<FunctionReturnType<typeof api.guestCheckout.getCheckout>>;

type SplitCheckout = Omit<Checkout, "split"> & { split: NonNullable<Checkout["split"]> };

// "changed": the requester corrected the amounts after this guest chose. Nothing was claimed.
export type ClaimOutcome = "claimed" | "recovered" | "unavailable" | "changed";

export type PayAnotherInput = { amountCents: number; confirmedPaidCents: number };

/** The guest's own claim (`undefined` while loading, `null` without one) and what they can do. */
export type SplitGuest = {
  share: FunctionReturnType<typeof api.requestSplit.getShare> | undefined;
  onClaim: (input: {
    phone: string;
    code: string;
    amountCents: number;
    version: number;
  }) => Promise<ClaimOutcome>;
  /** Explicit "Pagar otra parte": the amounts were confirmed on screen and are re-checked server-side. */
  onPayAnother: (input: PayAnotherInput) => Promise<"claimed" | "resumed" | "unavailable">;
  onPay: () => Promise<void>;
  onNotify: (phone: string) => Promise<void>;
  onRefresh: () => Promise<void>;
};

/**
 * A Request collected in shares. Amounts are shown before any phone is asked for; the guest
 * confirms one, verifies their phone, and only then holds a share and its own QR.
 */
export function GuestSplit({ checkout, guest }: { checkout: SplitCheckout; guest: SplitGuest }) {
  const { requester, split } = checkout;
  const { share } = guest;

  const [chosen, setChosen] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [taken, setTaken] = useState(false);
  const [changed, setChanged] = useState(false);
  // Available only after successful verification in this checkout, without storing the number.
  const [verifiedPhone, setVerifiedPhone] = useState<string>();
  // The terms the choice was made under, so a later edit is detected instead of charged.
  const [chosenVersion, setChosenVersion] = useState(split.version);

  if (share) {
    if (share.state === "paid") {
      return (
        <section className="panel stack" role="status">
          <h2 className="section-title">Tu parte está pagada</h2>
          <p className="text-muted-foreground">
            Tu pago de <Amount cents={share.amountCents} /> MXN quedó confirmado.
          </p>
          {checkout.state === "open" && share.canPayAnother && (
            <PayAnother
              paidCents={share.paidCents}
              amounts={split.amounts}
              onConfirm={guest.onPayAnother}
            />
          )}
          <a href="/#lista" className={buttonVariants({ variant: "secondary" })}>
            Haz tu primer cobro con Cozi
          </a>
        </section>
      );
    }

    if (checkout.state !== "open" || share.state === "closed") {
      // An attempt that may still settle is awaited, never called over: a late payment counts.
      return share.unresolved || share.attempt || share.push ? (
        <section className="panel stack" role="status">
          <h2 className="section-title">Estamos confirmando tu pago</h2>
          <p className="text-muted-foreground">
            Un pago de tu parte todavía podría confirmarse, así que no generamos otro código ni
            debes pagar de nuevo. Esta página se actualiza sola.
          </p>
          <Form
            className="stack"
            submit="Revisar estado"
            variant="secondary"
            fallback="No pudimos revisar el pago. Intenta de nuevo."
            onSubmit={guest.onRefresh}
          />
        </section>
      ) : (
        <Notice title="Este cobro ya no está disponible" />
      );
    }

    if (share.attempt) {
      return (
        <>
          <ShareAmount cents={share.amountCents} />
          <QrPayment
            pushAvailable={share.pushAvailable}
            attempt={share.attempt}
            amountCents={share.amountCents}
            reference={share.reference}
            requesterName={requester.name}
            fileName={`cozi-parte-${checkout.publicId.slice(0, 8)}.png`}
            onRefresh={guest.onRefresh}
          />
        </>
      );
    }

    if (share.push) {
      return (
        <>
          <ShareAmount cents={share.amountCents} />
          <NotificationStatus
            push={share.push}
            amountCents={share.amountCents}
            reference={share.reference}
            requesterName={requester.name}
            onRefresh={guest.onRefresh}
          />
        </>
      );
    }

    return (
      <>
        <ShareAmount cents={share.amountCents} />
        {share.unresolved ? (
          <section className="panel stack" role="status">
            <h2 className="section-title">Estamos verificando un pago anterior</h2>
            <p className="text-muted-foreground">
              {share.unresolvedMethod === "codi_push"
                ? "Una notificación anterior a tu banco todavía podría aprobarse, así que no generamos otro código ni otra notificación, y no debes pagar de nuevo."
                : "Un intento anterior de tu parte todavía podría confirmarse, así que no generamos otro código ni debes pagar de nuevo."}
            </p>
            <Form
              className="stack"
              submit="Revisar estado"
              variant="secondary"
              fallback="No pudimos revisar el pago. Intenta de nuevo."
              onSubmit={guest.onRefresh}
            />
          </section>
        ) : (
          <section className="panel stack">
            <h2 className="section-title">Paga tu parte</h2>
            <p className="text-muted-foreground">
              Pagas desde la app de tu banco con CoDi. Tu parte ya es tuya: nadie más puede tomarla.
            </p>
            <Form
              className="stack"
              submit="Usar un código QR"
              fallback="No pudimos generar el QR. Intenta de nuevo."
              onSubmit={guest.onPay}
            />
            {share.pushAvailable && (
              <NotificationOptIn onSend={guest.onNotify} verifiedPhone={verifiedPhone} />
            )}
          </section>
        )}
      </>
    );
  }

  if (!checkout.live || !split.verification) {
    return (
      <Notice
        title="Aún no puedes reservar tu parte"
        text="Los pagos por partes desde este enlace aún no están disponibles. Intenta más tarde."
      />
    );
  }

  const stale = chosen !== null && chosenVersion !== split.version;
  const ready = recovering || (chosen !== null && confirmed && !stale);

  return (
    <section className="panel stack">
      <h2 className="section-title">{recovering ? "Recupera tu parte" : "Elige tu parte"}</h2>
      {!recovering && (
        <>
          <p className="text-muted-foreground">
            {split.groupSize === 1
              ? "Este cobro tiene una parte para pagar."
              : `Este cobro se divide en ${split.groupSize} partes.`}{" "}
            Elige la que acordaste pagar.
          </p>
          {changed && (
            <p role="status" className="text-sm font-semibold">
              Quien te cobra cambió los montos. No se te cobró nada. Elige y confirma de nuevo tu
              parte.
            </p>
          )}
          {taken && (
            <p role="status" className="text-sm font-semibold">
              Esa parte ya la tomó otra persona. Elige una de las que siguen disponibles.
            </p>
          )}
          {/* The terms moved under a choice the guest already confirmed: they must pick again. */}
          {stale && (
            <p role="status" className="text-sm font-semibold">
              Los montos cambiaron mientras elegías. Revisa las opciones y confirma de nuevo.
            </p>
          )}
          {split.amounts.length === 0 ? (
            <p role="status">Ya no hay partes disponibles.</p>
          ) : (
            <fieldset className="stack min-w-0">
              <legend className="sr-only">Partes disponibles</legend>
              {split.amounts.map((option) => (
                <label key={option.amountCents} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="share"
                    checked={chosen === option.amountCents && !stale}
                    onChange={() => {
                      setChosen(option.amountCents);
                      setChosenVersion(split.version);
                      setConfirmed(false);
                      setChanged(false);
                      setTaken(false);
                    }}
                  />
                  <Amount cents={option.amountCents} />
                  <span className="text-sm text-muted-foreground">
                    {option.available === 1 ? "queda 1" : `quedan ${option.available}`}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {chosen !== null && !confirmed && !stale && (
            <div className="stack">
              <p>
                Vas a pagar <Amount cents={chosen} /> MXN. Confirma que es el monto que acordaste.
              </p>
              <Button onClick={() => setConfirmed(true)}>Sí, pagaré este monto</Button>
            </div>
          )}
        </>
      )}
      {ready && (
        <Form
          className="stack"
          submit={recovering ? "Verificar y recuperar" : "Verificar y reservar mi parte"}
          fallback="No pudimos verificar tu número. Intenta de nuevo."
          onSubmit={async (data) => {
            const phone = field(data, "phone");

            const outcome = await guest.onClaim({
              phone,
              code: field(data, "code"),
              amountCents: recovering ? 0 : (chosen ?? 0),
              version: recovering ? split.version : chosenVersion,
            });

            if (checkout.pushAvailable && (outcome === "claimed" || outcome === "recovered")) {
              setVerifiedPhone(phone);
            }

            if (outcome === "changed" && !recovering) {
              setChanged(true);
              setConfirmed(false);
              setChosen(null);
            }

            if (outcome === "unavailable") {
              setTaken(!recovering);
              setConfirmed(false);
              setChosen(null);

              if (recovering) {
                throw new Error("No encontramos una parte reservada con ese número.");
              }
            }
          }}
        >
          <p className="text-sm text-muted-foreground">
            Verificamos tu celular solo para este cobro. Nadie más lo ve y no se guarda para otros.
          </p>
          <Field
            name="phone"
            label="Tu celular"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            required
          />
          <Field
            name="code"
            label="Código de verificación"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            hint={checkout.mock ? "Modo de pruebas: el código es 000000." : undefined}
          />
        </Form>
      )}
      <Button
        variant="ghost"
        onClick={() => {
          setRecovering(!recovering);
          setConfirmed(false);
          setChosen(null);
        }}
      >
        {recovering ? "Elegir una parte" : "Ya reservé mi parte"}
      </Button>
    </section>
  );
}

/**
 * "Pagar otra parte": covering one more share is never implied. The guest picks an amount and
 * confirms what they already paid and what they will add before any new share is claimed.
 */
function PayAnother({
  paidCents,
  amounts,
  onConfirm,
}: {
  paidCents: number;
  amounts: Array<{ amountCents: number; available: number }>;
  onConfirm: SplitGuest["onPayAnother"];
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const [taken, setTaken] = useState(false);

  if (amounts.length === 0) {
    return null;
  }

  if (!open) {
    return <Button onClick={() => setOpen(true)}>Pagar otra parte</Button>;
  }

  return (
    <div className="stack">
      <h3 className="font-semibold">Pagar otra parte</h3>
      {taken && (
        <p role="status" className="text-sm font-semibold">
          Esa parte ya no está disponible. Elige una de las que siguen disponibles.
        </p>
      )}
      <fieldset className="stack min-w-0">
        <legend className="sr-only">Partes disponibles</legend>
        {amounts.map((option) => (
          <label key={option.amountCents} className="flex items-center gap-2">
            <input
              type="radio"
              name="another-share"
              checked={chosen === option.amountCents}
              onChange={() => {
                setChosen(option.amountCents);
                setTaken(false);
              }}
            />
            <Amount cents={option.amountCents} />
          </label>
        ))}
      </fieldset>
      {chosen !== null && (
        <dl className="grid gap-1 border-t border-dashed pt-3">
          <Row label="Ya pagaste" cents={paidCents} />
          <Row label="Pagarás adicionalmente" cents={chosen} strong />
          <Row label="Total que habrás pagado" cents={paidCents + chosen} />
        </dl>
      )}
      {chosen !== null && (
        <Form
          className="stack"
          submit="Sí, pagaré esta parte adicional"
          fallback="No pudimos reservar la parte. Intenta de nuevo."
          onSubmit={async () => {
            if (
              (await onConfirm({ amountCents: chosen, confirmedPaidCents: paidCents })) ===
              "unavailable"
            ) {
              setTaken(true);
              setChosen(null);
            }
          }}
        />
      )}
    </div>
  );
}

/** The guest's own share, kept apart from the group balance above it. */
function ShareAmount({ cents }: { cents: number }) {
  return (
    <section className="panel stack">
      <h2 className="section-title">Tu parte</h2>
      <p>
        <Amount cents={cents} /> MXN
      </p>
    </section>
  );
}
