import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Avatar, Form, Loading, field } from "@/components/cozi";
import { AuthFields } from "@/components/sign-in-form";
import { authClient } from "@/lib/auth-client";

type DeviceSession = {
  user: { id: string; name: string; email: string };
  session: { id: string; token: string };
};

// The server reads the session cookie on the next request, so a full load picks up the new account.
function enterApp() {
  window.location.assign("/dashboard");
}

/** Accounts signed in on this browser, like the app's "Cuentas" screen. */
export function AccountSwitcher() {
  const { data: current } = authClient.useSession();
  const [sessions, setSessions] = useState<Array<DeviceSession>>();
  const [adding, setAdding] = useState<"signin" | "signup" | null>(null);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    void authClient.multiSession
      .listDeviceSessions()
      .then((result) => setSessions(result.data ?? []))
      .catch(() => setSessions([]));
  }, []);

  const summaries = useQuery(
    api.users.getAccountSummaries,
    sessions?.length ? { authUserIds: sessions.map((item) => item.user.id) } : "skip",
  );

  async function switchTo(sessionToken: string) {
    setSwitching(true);

    const { error } = await authClient.multiSession.setActive({ sessionToken });

    if (error) {
      toast.error("No pudimos cambiar de cuenta. Intenta de nuevo.");
      setSwitching(false);

      return;
    }

    enterApp();
  }

  return (
    <section aria-labelledby="cuentas-title" className="panel space-y-3">
      <div>
        <h2 id="cuentas-title" className="section-title">
          Cuentas
        </h2>
        <p className="text-sm text-muted-foreground">
          Cambia entre tu cuenta personal y la de tu negocio sin cerrar sesión.
        </p>
      </div>
      {!sessions ? (
        <Loading />
      ) : (
        <ul aria-busy={switching} className="divide-y">
          {sessions.map((item) => {
            const active = item.session.id === current?.session.id;
            const summary = summaries?.find((entry) => entry.authUserId === item.user.id);
            const name = summary?.displayName ?? item.user.name;

            return (
              <li
                aria-current={active ? "true" : undefined}
                key={item.session.id}
                className="flex min-h-16 items-center gap-3 py-2"
              >
                <Avatar name={name} />
                <div className="min-w-0 flex-1">
                  <p className="wrap-anywhere font-semibold">{name}</p>
                  <p className="wrap-anywhere text-sm text-muted-foreground">
                    {summary && `${summary.accountType === "business" ? "Negocio" : "Personal"} · `}
                    {item.user.email}
                  </p>
                </div>
                {active ? (
                  <span className="inline-flex items-center gap-1 text-sm font-semibold">
                    <CheckIcon aria-hidden className="size-4" /> Activa
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Cambiar a ${name}, ${item.user.email}`}
                    disabled={switching}
                    onClick={() => void switchTo(item.session.token)}
                  >
                    Cambiar
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {switching && (
        <p role="status" className="text-sm text-muted-foreground">
          Cambiando de cuenta…
        </p>
      )}
      {adding ? (
        <Form
          className="stack border-t pt-4"
          submit={adding === "signup" ? "Crear y entrar" : "Entrar"}
          fallback={
            adding === "signup"
              ? "No pudimos crear la cuenta. Revisa tu correo y usa una contraseña de al menos 8 caracteres."
              : "No pudimos entrar. Revisa tu correo y contraseña."
          }
          onSubmit={async (data) => {
            const password = String(data.get("password") ?? "");

            const { error } =
              adding === "signup"
                ? await authClient.signUp.email({
                    name: field(data, "name"),
                    email: field(data, "email"),
                    password,
                  })
                : await authClient.signIn.email({ email: field(data, "email"), password });

            if (error) {
              throw new Error(error.code);
            }

            enterApp();
          }}
        >
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Agregar cuenta">
            <Button
              className="h-auto px-2 py-2"
              type="button"
              size="sm"
              variant={adding === "signin" ? "default" : "secondary"}
              aria-pressed={adding === "signin"}
              onClick={() => setAdding("signin")}
            >
              Ya tengo cuenta
            </Button>
            <Button
              className="h-auto px-2 py-2"
              type="button"
              size="sm"
              variant={adding === "signup" ? "default" : "secondary"}
              aria-pressed={adding === "signup"}
              onClick={() => setAdding("signup")}
            >
              Crear una nueva
            </Button>
          </div>
          <AuthFields signup={adding === "signup"} />
          <button
            type="button"
            className="min-h-11 text-sm font-semibold text-muted-foreground"
            onClick={() => setAdding(null)}
          >
            Cancelar
          </button>
        </Form>
      ) : (
        <Button variant="secondary" className="w-full" onClick={() => setAdding("signin")}>
          <PlusIcon /> Agregar cuenta
        </Button>
      )}
    </section>
  );
}
