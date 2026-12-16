import { HANDLE_PATTERN, normalizeHandle } from "@cozi/backend/convex/lib/identifiers";
import { StorefrontIcon, UserIcon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { ConvexError } from "convex/values";

import { Field, Form, field } from "@/components/cozi";

import { Reveal } from "./reveal";

/** Normalises a typed @handle or throws the user-facing error. */
export function businessHandle(input: string): string {
  const handle = normalizeHandle(input);

  if (!HANDLE_PATTERN.test(handle)) {
    throw new ConvexError("Usa de 3 a 20 letras, números o guiones bajos en el @handle.");
  }

  return handle;
}

export function Audiences({ waitlistOpen }: { waitlistOpen: boolean }) {
  const navigate = useNavigate();

  return (
    <section id="negocios" aria-labelledby="negocios-title" className="block">
      <div className="wrap">
        <Reveal>
          <p className="eyebrow">Personal y negocios</p>
        </Reveal>
        <Reveal delay={0.09}>
          <h2 id="negocios-title">Para ti y para tu negocio.</h2>
        </Reveal>
        <div className="aud">
          <Reveal className="aud-item">
            <article className="card">
              <span aria-hidden="true" className="ic">
                <UserIcon size={24} />
              </span>
              <h3>Cozi personal</h3>
              <p>Manda, cobra y divide la cuenta con tu gente. Sin comisiones con CoDi.</p>
              {waitlistOpen && (
                <a href="#lista" className="btn btn-secondary">
                  Unirme a la lista
                </a>
              )}
            </article>
          </Reveal>
          <Reveal className="aud-item" delay={0.09}>
            <article className="card">
              <span aria-hidden="true" className="ic">
                <StorefrontIcon size={24} />
              </span>
              <h3>Cozi negocios</h3>
              <p>
                Recibe avisos de pedidos y pagos, y consulta el cierre del día. Para ver un
                catálogo, escribe el @handle del negocio.
              </p>
              <Form
                className="stack aud-form"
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
                  placeholder="nombre_del_negocio"
                  required
                  maxLength={21}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </Form>
            </article>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
