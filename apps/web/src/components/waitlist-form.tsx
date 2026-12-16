import { api } from "@cozi/backend/convex/_generated/api";
import { HANDLE_PATTERN, normalizeHandle } from "@cozi/backend/convex/lib/identifiers";
import { Button } from "@cozi/ui/components/button";
import { AtIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { useAction } from "convex/react";
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";

import { field } from "@/components/cozi";
import { errorMessage } from "@/lib/cozi";

export function WaitlistForm({ disabled }: { disabled: boolean }) {
  const joinWaitlist = useAction(api.waitlist.join);
  const handleId = useId();
  const emailId = useId();
  const submitting = useRef(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (disabled || submitting.current) {
      return;
    }

    const data = new FormData(event.currentTarget);
    const normalizedHandle = normalizeHandle(field(data, "handle"));
    const cleanEmail = field(data, "email").toLowerCase();

    if (!HANDLE_PATTERN.test(normalizedHandle)) {
      setError("Usa de 3 a 20 letras, números o guiones bajos en tu @handle.");

      return;
    }

    submitting.current = true;
    setBusy(true);
    setError("");

    try {
      await joinWaitlist({ email: cleanEmail, handle: normalizedHandle });
      setSubmittedEmail(cleanEmail);
    } catch (caughtError: unknown) {
      setError(errorMessage(caughtError, "No pudimos registrar tu solicitud. Intenta de nuevo."));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (submittedEmail) {
    return (
      <div role="status" className="w-success">
        <span aria-hidden="true" className="w-success-icon">
          <EnvelopeSimpleIcon weight="bold" size={20} />
        </span>
        <div className="min-w-0">
          <p className="w-success-title">Revisa tu correo para confirmar</p>
          <p className="w-success-body">
            Enviamos un enlace a{" "}
            <strong className="font-semibold text-foreground">{submittedEmail}</strong>. Ábrelo en
            los próximos 30 minutos para confirmar tu solicitud en la lista de espera de la app
            móvil. Si no lo encuentras, revisa tu carpeta de spam.
          </p>
          <button
            type="button"
            onClick={() => {
              setSubmittedEmail(null);
              setError("");
            }}
            className="w-success-reset"
          >
            Usar otro correo
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      method="post"
      onSubmit={handleSubmit}
      onChange={() => {
        if (error) {
          setError("");
        }
      }}
      aria-busy={busy}
      className="waitlist-form"
    >
      <fieldset disabled={disabled || busy}>
        <div className="waitlist-field">
          <label htmlFor={handleId}>Tu @handle</label>
          <div className="w-input">
            <AtIcon aria-hidden="true" size={20} />
            <input
              id={handleId}
              name="handle"
              type="text"
              placeholder="sofia"
              maxLength={21}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
            />
          </div>
        </div>

        <div className="waitlist-field">
          <label htmlFor={emailId}>Correo electrónico</label>
          <div className="w-input">
            <EnvelopeSimpleIcon aria-hidden="true" size={20} />
            <input
              id={emailId}
              name="email"
              type="email"
              placeholder="tu@correo.com"
              autoComplete="email"
              autoCapitalize="none"
              maxLength={254}
              required
            />
          </div>
        </div>

        <Button type="submit" size="lg" className="w-submit">
          {busy ? "Enviando…" : "Unirme a la lista"}
        </Button>
      </fieldset>

      {error ? (
        <p role="alert" className="w-error">
          {error}
        </p>
      ) : (
        <p className="w-note">
          Lista de espera para la app en iOS y Android. Te enviaremos un correo para confirmar tu
          solicitud.
        </p>
      )}
    </form>
  );
}
