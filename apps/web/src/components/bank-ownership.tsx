import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";

import { Amount, Field, Form, field } from "@/components/cozi";

type Ownership = "pending" | "confirmed" | "rejected" | null;

export type OwnershipCheck = NonNullable<
  FunctionReturnType<typeof api.pey.actions.linkBankAccount>["ownershipCheck"]
>;

export type OwnershipTarget = {
  bankAccountId: Id<"bankAccounts">;
  masked: string;
  /** Intento que ya trae el vínculo o la lista; `null` si hay que pedir el aviso. */
  check: OwnershipCheck | null;
  /** Pey ya registró la cuenta y Banxico la puede comprobar. */
  canCheck: boolean;
  error?: string | null;
};

type Report = FunctionReturnType<typeof api.pey.actions.confirmBankOwnershipPayment>;

function nationalPhone(phone: string | null) {
  const digits = phone?.replaceAll(/\D/g, "").slice(-10) ?? "";

  return /^\d{10}$/.test(digits) ? digits : "";
}

function PushForm({
  submit,
  defaultPhone,
  onSend,
}: {
  submit: string;
  defaultPhone: string;
  onSend: (phone: string) => Promise<void>;
}) {
  return (
    <Form
      className="stack"
      submit={submit}
      variant="secondary"
      fallback="No pudimos enviar el aviso. Intenta de nuevo."
      onSubmit={(data) => onSend(field(data, "phone"))}
    >
      <Field
        name="phone"
        label="Celular activo en CoDi"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        pattern="[0-9]{10}"
        maxLength={10}
        required
        defaultValue={defaultPhone}
        hint="10 dígitos. Solo lo usamos para este aviso."
      />
    </Form>
  );
}

/**
 * "Comprueba tu cuenta": el microcobro de $0.01 que demuestra que la CLABE es de quien
 * la vincula. Push CoDi por defecto; el QR es la salida si el aviso no llega. Ningún
 * intento nuevo se genera si un pago ya se vio pero sigue sin resolverse.
 */
export default function BankOwnership({
  target,
  ownership,
  onClose,
  onRecapture,
}: {
  target: OwnershipTarget;
  /** Estado reactivo de la cuenta (la lista se actualiza con el webhook). */
  ownership: Ownership;
  onClose: () => void;
  onRecapture: () => void;
}) {
  const profile = useQuery(api.users.getMe);
  const startCheck = useAction(api.pey.actions.startBankOwnershipCheck);
  const confirmPayment = useAction(api.pey.actions.confirmBankOwnershipPayment);
  const [check, setCheck] = useState(target.check);
  const [report, setReport] = useState<Report | null>(null);
  const profilePhone = nationalPhone(profile?.phone ?? null);

  const confirmed = ownership === "confirmed" || check?.ownership === "confirmed";
  const rejected = ownership === "rejected" || report?.ownership === "rejected";
  const mismatched = Boolean(report?.lastAttemptMismatched) && !confirmed && !rejected;
  const unresolved = Boolean(report?.unresolvedPayment) && !confirmed;
  const attemptsLeft = Math.max(0, 3 - (report?.attempts ?? 0));
  const method = check?.method;

  async function send(nextMethod: "push" | "qr", payerPhone?: string) {
    const next = await startCheck({
      bankAccountId: target.bankAccountId,
      method: nextMethod,
      payerPhone: nextMethod === "push" ? payerPhone : undefined,
    });

    setCheck(next);
    setReport(null);

    if (next.ownership === "confirmed") {
      toast.success("Tu cuenta quedó comprobada");
    } else if (nextMethod === "qr") {
      toast.info("Este es tu QR de CoDi");
    } else {
      toast.info(
        next.reused
          ? "CoDi ya tiene un aviso en curso. Si no te llega, pide el QR."
          : "Enviamos el aviso CoDi a tu celular",
      );
    }
  }

  if (confirmed) {
    return (
      <section className="panel stack" role="status">
        <h2 className="section-title">Cuenta comprobada</h2>
        <p>Ya sabemos que {target.masked} es tuya. Esta cuenta ya puede recibir pagos por CoDi.</p>
        <Button onClick={onClose}>Listo</Button>
      </section>
    );
  }

  if (rejected) {
    return (
      <section className="panel stack">
        <h2 className="section-title">No pudimos comprobar esta cuenta</h2>
        <p>Captúrala de nuevo para intentarlo otra vez. La CLABE no quedó ligada a tu perfil.</p>
        <Button onClick={onRecapture}>Capturar otra cuenta</Button>
        <Button variant="ghost" onClick={onClose}>
          Después
        </Button>
      </section>
    );
  }

  return (
    <section className="panel stack">
      <h2 className="section-title">Comprueba tu cuenta</h2>
      <p>
        Para que esta cuenta reciba dinero, paga <Amount cents={check?.amountCents ?? 1} /> desde
        ella. Así sabemos que es tuya. El centavo no se devuelve.
      </p>
      <p className="text-sm text-muted-foreground">{target.masked} · MXN · CoDi</p>

      {target.error && target.canCheck && (
        <p className="text-sm text-muted-foreground">{target.error}</p>
      )}

      {!target.canCheck && !check ? (
        <p className="text-sm text-muted-foreground">
          {target.error ?? "Podrás comprobarla desde tu cuenta en cuanto Banxico la active."}
        </p>
      ) : mismatched ? (
        <>
          <p>
            <strong>Pagaste desde otra cuenta, intenta desde la que capturaste.</strong>
          </p>
          <p className="text-sm text-muted-foreground">
            {attemptsLeft === 1
              ? "Te queda 1 intento de 3."
              : `Te quedan ${attemptsLeft} intentos de 3.`}
          </p>
          {method === "codi_qr" ? (
            <Form
              className="stack"
              submit="Generar otro cobro"
              fallback="No pudimos generar el QR. Intenta de nuevo."
              onSubmit={() => send("qr")}
            />
          ) : (
            <PushForm
              submit="Generar otro cobro"
              defaultPhone={profilePhone}
              onSend={(phone) => send("push", phone)}
            />
          )}
        </>
      ) : unresolved ? (
        <p>
          <strong>Recibimos tu pago, pero todavía no sabemos desde qué cuenta salió.</strong> No
          pagues de nuevo; lo estamos revisando y aquí verás el resultado.
        </p>
      ) : method === "codi_qr" ? (
        <>
          <p>Escanea este código desde la app de tu banco y paga el centavo desde esta cuenta.</p>
          {check?.qrImageUrl ? (
            <figure className="space-y-2">
              <img
                src={check.qrImageUrl}
                alt="Código QR de CoDi para comprobar tu cuenta"
                className="aspect-square w-full max-w-64 rounded-md bg-white p-3"
              />
            </figure>
          ) : (
            <p className="text-sm text-muted-foreground">
              El QR todavía se está preparando. Vuelve a intentarlo en un momento.
            </p>
          )}
          {check?.deepLink && (
            <a href={check.deepLink} className={buttonVariants({ variant: "secondary" })}>
              Abrir CoDi
            </a>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-semibold">
              ¿Prefieres el aviso en tu celular?
            </summary>
            <div className="mt-3">
              <PushForm
                submit="Enviar aviso a mi celular"
                defaultPhone={profilePhone}
                onSend={(phone) => send("push", phone)}
              />
            </div>
          </details>
        </>
      ) : method === "codi_push" ? (
        <>
          <p>
            Te enviamos una notificación de CoDi a tu celular. Ábrela y confirma el pago desde esta
            misma cuenta.
          </p>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">¿No te llegó? Ver QR</summary>
            <div className="mt-3 stack">
              <p className="text-sm text-muted-foreground">
                Paga el centavo con un QR de CoDi desde la app de tu banco. Si el aviso no llega a
                tu celular, puedes probar con otro número.
              </p>
              <Form
                className="stack"
                submit="Mostrar QR"
                variant="secondary"
                fallback="No pudimos generar el QR. Intenta de nuevo."
                onSubmit={() => send("qr")}
              />
              <PushForm
                submit="Enviar a otro celular"
                defaultPhone={profilePhone}
                onSend={(phone) => send("push", phone)}
              />
            </div>
          </details>
        </>
      ) : (
        <>
          <p>
            Te vamos a enviar un aviso de CoDi a tu celular. Confírmalo desde la app de tu banco y
            vuelve aquí.
          </p>
          <PushForm
            submit="Enviar aviso a mi celular"
            defaultPhone={profilePhone}
            onSend={(phone) => send("push", phone)}
          />
          <details>
            <summary className="cursor-pointer text-sm font-semibold">
              Prefiero un código QR
            </summary>
            <div className="mt-3">
              <Form
                className="stack"
                submit="Mostrar QR"
                variant="secondary"
                fallback="No pudimos generar el QR. Intenta de nuevo."
                onSubmit={() => send("qr")}
              />
            </div>
          </details>
        </>
      )}

      {!mismatched && (target.canCheck || check) && (
        <Form
          className="stack"
          submit="Ya pagué"
          fallback="No pudimos revisar tu pago. Intenta de nuevo."
          onSubmit={async () => {
            const result = await confirmPayment({ bankAccountId: target.bankAccountId });

            setReport(result);

            if (result.ownership === "confirmed") {
              toast.success("¡Cuenta comprobada!");
            } else if (result.ownership === "rejected") {
              toast.error("No pudimos comprobar esta cuenta.");
            } else if (result.lastAttemptMismatched) {
              toast.error("Pagaste desde otra cuenta.");
            } else if (result.unresolvedPayment) {
              toast.info("Recibimos tu pago; lo estamos revisando.");
            } else if (!result.paymentSeen) {
              toast.info("Aún no vemos tu pago. Puede tardar unos minutos.");
            }
          }}
        />
      )}

      <Button variant="ghost" onClick={onClose}>
        Después
      </Button>
    </section>
  );
}
