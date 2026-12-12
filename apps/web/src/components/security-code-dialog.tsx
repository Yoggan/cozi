import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { ShieldCheckIcon, XIcon } from "@phosphor-icons/react";
import { useAction, useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Field, Form, Loading, field } from "@/components/cozi";
import { errorMessage } from "@/lib/cozi";

export type SecurityMode = "confirm" | "change";

type Purpose = "bankAccount" | "enroll" | "currentPhone" | "newPhone";

type Step =
  | { kind: "phone"; purpose: "enroll" | "newPhone" }
  | { kind: "code"; purpose: Purpose; maskedPhone: string; phone?: string };

// Without a verified phone we enroll one first; with one, the code confirms it.
export function startStep(mode: SecurityMode, maskedPhone: string | null): Step {
  if (!maskedPhone) {
    return { kind: "phone", purpose: "enroll" };
  }

  return {
    kind: "code",
    purpose: mode === "confirm" ? "bankAccount" : "currentPhone",
    maskedPhone,
  };
}

// Confirming the current phone is step one of a change; the new number's code ends it.
export function afterVerify(purpose: Purpose) {
  return purpose === "currentPhone" ? ({ kind: "phone", purpose: "newPhone" } as const) : "done";
}

export function SecurityCodeDialog({
  open,
  mode,
  onClose,
  onVerified,
}: {
  open: boolean;
  mode: SecurityMode;
  onClose: () => void;
  onVerified: () => Promise<void> | void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const status = useQuery(api.securityPhone.status, open ? {} : "skip");
  const sendCode = useAction(api.securityPhone.sendCode);
  const verifyCode = useAction(api.securityPhone.verifyCode);
  const [step, setStep] = useState<Step | null>(null);
  // The last finished send per step: the code step only claims a code went out once it resolves.
  const [sent, setSent] = useState<{ key: string; error: string | null } | null>(null);
  const [resending, setResending] = useState(false);
  const sentFor = useRef("");
  // Bumped on every close, so a send or verify that resolves after dismissal does nothing.
  const session = useRef(0);
  const bodyId = useId();
  // Until the user moves on, the first step follows the profile's phone state.
  const current = open ? (step ?? (status ? startStep(mode, status.maskedPhone) : null)) : null;
  const currentKey = current ? `${current.kind}:${current.purpose}` : "";
  const sending = resending || (current?.kind === "code" && sent?.key !== currentKey);
  const sendError = sent?.key === currentKey ? sent.error : null;

  function close() {
    // shortcut: state resets here, so parents must close through onClose and not flip `open`.
    session.current += 1;
    sentFor.current = "";
    setStep(null);
    setSent(null);
    onClose();
  }

  useEffect(() => {
    if (!open || !current) {
      return;
    }

    // One send per step, also when the cached phone state settles after opening.
    const key = `${current.kind}:${current.purpose}`;

    if (sentFor.current === key) {
      return;
    }

    sentFor.current = key;

    if (current.kind === "code") {
      const opened = session.current;

      const settle = (error: string | null) => {
        if (opened === session.current) {
          setSent({ key, error });
        }
      };

      sendCode({ purpose: current.purpose }).then(
        () => settle(null),
        (error: unknown) =>
          settle(errorMessage(error, "No pudimos mandar el código. Intenta de nuevo.")),
      );
    }
  }, [open, current, sendCode]);

  useEffect(() => {
    const node = dialog.current;

    if (!node) {
      return;
    }

    if (!open) {
      if (node.open) {
        node.close();
      }

      return;
    }

    if (!node.open) {
      node.showModal();
    }

    node.querySelector<HTMLElement>("input")?.focus();
  }, [open, current?.kind, current?.purpose]);

  async function requestCode(purpose: Purpose, phone?: string) {
    const result = await sendCode(phone ? { purpose, phone } : { purpose });

    sentFor.current = `code:${purpose}`;
    setSent({ key: `code:${purpose}`, error: null });
    setStep({ kind: "code", purpose, maskedPhone: result.maskedPhone, phone });
  }

  async function resend(current: Extract<Step, { kind: "code" }>) {
    const retrying = sendError !== null;

    setResending(true);

    try {
      await requestCode(current.purpose, current.phone);

      if (!retrying) {
        toast.success("Listo, te mandamos otro código");
      }
    } catch (error) {
      setSent({
        key: `code:${current.purpose}`,
        error: errorMessage(error, "No pudimos mandar el código. Intenta de nuevo."),
      });
    } finally {
      setResending(false);
    }
  }

  async function confirmCode(current: Extract<Step, { kind: "code" }>, code: string) {
    const opened = session.current;

    try {
      await verifyCode(
        current.phone
          ? { purpose: current.purpose, phone: current.phone, code }
          : { purpose: current.purpose, code },
      );
    } catch (error) {
      // A wrong code stays wrong; clear it so another tap doesn't spend an attempt.
      const input = dialog.current?.querySelector<HTMLInputElement>('input[name="code"]');

      if (input) {
        input.value = "";
      }

      throw error;
    }

    if (opened !== session.current) {
      return;
    }

    if (current.purpose === "bankAccount" || (current.purpose === "enroll" && mode === "confirm")) {
      // The code allows one bank change, so spend it now or the user starts over.
      try {
        await onVerified();
      } catch (error) {
        toast.error(errorMessage(error, "No pudimos completar el cambio. Intenta de nuevo."));
      }

      close();

      return;
    }

    const next = afterVerify(current.purpose);

    if (next !== "done") {
      setStep(next);

      return;
    }

    toast.success(
      current.purpose === "newPhone"
        ? "Listo, cambiamos tu teléfono de seguridad"
        : "Listo, guardamos tu teléfono de seguridad",
    );
    close();
  }

  const title = !current
    ? "Código por SMS"
    : current.kind === "phone"
      ? current.purpose === "newPhone"
        ? "Tu nuevo celular"
        : "Protege tu cuenta"
      : current.purpose === "currentPhone"
        ? "Confirma que eres tú"
        : "Escribe el código";

  return (
    <dialog
      ref={dialog}
      onClose={close}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="panel m-auto w-full max-w-md text-foreground backdrop:bg-black/60"
    >
      <div className="space-y-4" aria-live="polite">
        <div className="flex items-start gap-3">
          <span className="icon-chip">
            <ShieldCheckIcon aria-hidden className="size-5" />
          </span>
          <h2 id={titleId} className="flex-1 self-center text-xl font-bold tracking-tight">
            {title}
          </h2>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Cerrar" onClick={close}>
            <XIcon className="size-5" />
          </Button>
        </div>
        {!current ? (
          <Loading />
        ) : current.kind === "phone" ? (
          <>
            <p id={bodyId} className="text-muted-foreground">
              {current.purpose === "newPhone"
                ? "Escribe el número al que quieres recibir tus códigos."
                : "Agrega un celular para proteger tu cuenta. Ahí te llegarán los códigos para cambiar dónde recibes tu dinero."}
            </p>
            <Form
              className="stack"
              submit="Mandar código"
              fallback="No pudimos mandar el código. Intenta de nuevo."
              onSubmit={async (data) => requestCode(current.purpose, field(data, "phone"))}
            >
              <Field
                name="phone"
                label="Celular (10 dígitos)"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                pattern="[0-9]{10}"
                maxLength={10}
                hint="Número de México, sin espacios."
                required
              />
            </Form>
          </>
        ) : (
          <>
            {sending ? (
              <p id={bodyId} className="text-muted-foreground">
                Mandando el código al {current.maskedPhone}…
              </p>
            ) : sendError ? (
              <p id={bodyId} role="alert" className="text-destructive">
                {sendError}
              </p>
            ) : (
              <p id={bodyId} className="text-muted-foreground">
                Te mandamos un código al {current.maskedPhone}.
              </p>
            )}
            {current.purpose === "currentPhone" && (
              <p className="text-sm text-muted-foreground">
                ¿Ya no tienes ese número? Escríbenos a soporte.
              </p>
            )}
            <Form
              className="stack"
              submit="Confirmar"
              fallback="No pudimos confirmar el código. Intenta de nuevo."
              onSubmit={async (data) => confirmCode(current, field(data, "code"))}
            >
              <Field
                name="code"
                label="Código de 6 dígitos"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                aria-describedby={bodyId}
                required
              />
            </Form>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-busy={sending}
              disabled={sending}
              onClick={() => resend(current)}
            >
              {sendError ? "Intentar de nuevo" : "Reenviar código"}
            </Button>
          </>
        )}
      </div>
    </dialog>
  );
}
