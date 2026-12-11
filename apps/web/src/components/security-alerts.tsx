import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { ShieldCheckIcon } from "@phosphor-icons/react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";

type Alert = FunctionReturnType<typeof api.securityAlerts.list>[number];

/**
 * Avisos de seguridad dentro de la app. "No fui yo" y "No lo reconozco" piden
 * confirmación porque quitan la cuenta, bloquean la CLABE y/o cierran sesiones.
 */
export default function SecurityAlerts() {
  const alerts = useQuery(api.securityAlerts.list);
  const dismiss = useMutation(api.securityAlerts.dismiss);
  const notMe = useMutation(api.securityAlerts.markAccountLinkedNotMe);
  const notRecognized = useMutation(api.securityAlerts.markAccountRemovedNotRecognized);
  const [confirming, setConfirming] = useState<string | null>(null);

  const pending = alerts?.filter((alert) => !alert.handled) ?? [];

  if (pending.length === 0) {
    return null;
  }

  async function handle(alert: Alert) {
    try {
      if (alert.kind === "account_linked") {
        const result = await notMe({ alertId: alert._id });

        toast.success(
          result.sessionsRevoked
            ? "Quitamos la cuenta y cerramos tus otras sesiones."
            : "Quitamos la cuenta y bloqueamos esa CLABE. Cierra tus otras sesiones por seguridad.",
        );
      } else {
        await notRecognized({ alertId: alert._id });
        toast.success("Bloqueamos esa CLABE y abrimos un caso con soporte.");
      }

      setConfirming(null);
    } catch {
      toast.error("No pudimos completar la acción. Contacta a soporte.");
    }
  }

  return (
    <section aria-label="Avisos de seguridad" className="stack">
      {pending.map((alert) => {
        const linked = alert.kind === "account_linked";

        return (
          <article key={alert._id} role="alert" className="panel stack border-warning/40">
            <div className="flex items-start gap-3">
              <span className="icon-chip">
                <ShieldCheckIcon aria-hidden className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold">{alert.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{alert.body}</p>
              </div>
            </div>
            {confirming === alert._id ? (
              <div className="stack">
                <p className="text-sm">
                  {linked
                    ? "Vamos a quitar esta cuenta de tu perfil, bloquear la CLABE y cerrar tus otras sesiones."
                    : "Vamos a bloquear esta CLABE para todos y abrir un caso con soporte."}{" "}
                  ¿Seguro?
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" onClick={() => void handle(alert)}>
                    Sí, {alert.actionLabel.toLocaleLowerCase("es-MX")}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>
                    Cancelar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setConfirming(alert._id)}>
                  {alert.actionLabel}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    void dismiss({ alertId: alert._id }).catch(() =>
                      toast.error("No pudimos descartar el aviso."),
                    );
                  }}
                >
                  Descartar
                </Button>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
