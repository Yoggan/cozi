import { HANDLE_PATTERN, normalizeHandle } from "@cozi/backend/convex/lib/identifiers";
import { useNavigate } from "@tanstack/react-router";
import { ConvexError } from "convex/values";
import { StorefrontIcon, UserIcon } from "@phosphor-icons/react";

import { Field, Form, field } from "@/components/cozi";
import { buttonVariants } from "@cozi/ui/components/button";

/** Normalises a typed @handle or throws the user-facing error. */
export function businessHandle(input: string): string {
  const handle = normalizeHandle(input);

  if (!HANDLE_PATTERN.test(handle)) {
    throw new ConvexError("Usa de 3 a 20 letras, números o guiones bajos en el @handle.");
  }

  return handle;
}

const CARD = "flex flex-col rounded-3xl bg-card p-6 text-card-foreground sm:p-8";
const ICON = "flex size-12 items-center justify-center rounded-full bg-highlight/15";

export function Audiences({ waitlistOpen }: { waitlistOpen: boolean }) {
  const navigate = useNavigate();

  return (
    <section id="negocios" aria-labelledby="negocios-title" className="py-16 sm:py-24">
      <div className="mx-auto w-full max-w-5xl px-4 sm:px-8">
        <div className="rounded-[2rem] bg-brand p-6 text-brand-foreground sm:p-12">
          <h2 id="negocios-title" className="text-3xl font-bold tracking-tight sm:text-4xl">
            Para ti y para tu negocio.
          </h2>
          <div className="mt-8 grid gap-4 sm:mt-12 sm:gap-6 lg:grid-cols-2">
            <article className={CARD}>
              <span aria-hidden="true" className={ICON}>
                <UserIcon className="size-6" />
              </span>
              <h3 className="mt-6 text-xl font-semibold tracking-tight">Cozi personal</h3>
              <p className="mt-2 text-base text-muted-foreground">
                Manda, cobra y divide la cuenta con tu gente. Sin comisiones con CoDi.
              </p>
              {waitlistOpen && (
                <a
                  href="#lista"
                  className={`${buttonVariants({ variant: "secondary", size: "lg" })} mt-8 self-start`}
                >
                  Unirme a la lista
                </a>
              )}
            </article>
            <article className={CARD}>
              <span aria-hidden="true" className={ICON}>
                <StorefrontIcon className="size-6" />
              </span>
              <h3 className="mt-6 text-xl font-semibold tracking-tight">Cozi negocios</h3>
              <p className="mt-2 text-base text-muted-foreground">
                Recibe avisos de pedidos y pagos, y consulta el cierre del día. Para ver un
                catálogo, escribe el @handle del negocio.
              </p>
              <Form
                className="stack mt-8"
                submit="Ver catálogo"
                variant="secondary"
                onSubmit={async (data) => {
                  const handle = businessHandle(field(data, "handle"));

                  await navigate({ to: "/b/$handle", params: { handle } });
                }}
              >
                <Field
                  name="handle"
                  label="@handle del negocio"
                  placeholder="@nombre_del_negocio"
                  required
                  maxLength={21}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </Form>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
}
