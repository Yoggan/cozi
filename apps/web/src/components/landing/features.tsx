import { AtIcon, QrCodeIcon, UsersIcon } from "@phosphor-icons/react";

const FEATURES = [
  {
    icon: QrCodeIcon,
    title: "Cobra con CoDi",
    body: "Crea un cobro con QR y te pagan con CoDi al momento.",
  },
  {
    icon: UsersIcon,
    title: "Divide la cuenta",
    body: "Reparte un pedido en partes iguales o exactas y ve quién ya pagó.",
  },
  {
    icon: AtIcon,
    title: "Tu gente a un toque",
    body: "Guarda a tus contactos por su @handle y encuéntralos sin buscar.",
  },
];

export function Features() {
  return (
    <section id="funciones" aria-labelledby="funciones-title" className="py-16 sm:py-24">
      <div className="mx-auto w-full max-w-5xl px-4 sm:px-8">
        <p className="text-xs font-semibold uppercase tracking-[0.15em] text-muted-foreground">
          Lo que puedes hacer
        </p>
        <h2 id="funciones-title" className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">
          Todo lo que pasa con tu dinero, claro.
        </h2>
        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <li key={title} className="rounded-3xl border bg-card p-6">
              <span className="flex size-12 items-center justify-center rounded-full bg-highlight/15">
                <Icon aria-hidden="true" className="size-6" />
              </span>
              <h3 className="mt-6 text-lg font-semibold tracking-tight">{title}</h3>
              <p className="mt-2 text-base text-muted-foreground">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
