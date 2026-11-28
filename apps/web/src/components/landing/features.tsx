import { AtSign, BadgePercent, Bell, QrCode, ReceiptText, Users } from "lucide-react";

const FEATURES = [
  {
    icon: QrCode,
    title: "Cobra con CoDi",
    body: "Crea un cobro con QR y te pagan con CoDi al momento.",
  },
  {
    icon: Users,
    title: "Divide la cuenta",
    body: "Reparte un pedido en partes iguales o exactas y ve quién ya pagó.",
  },
  {
    icon: AtSign,
    title: "Tu gente a un toque",
    body: "Guarda a tus contactos por su @handle y encuéntralos sin buscar.",
  },
  {
    icon: Bell,
    title: "Avisos para tu negocio",
    body: "En la app, activa avisos cuando te pagan un pedido o te escribe un cliente.",
  },
  {
    icon: ReceiptText,
    title: "Cierre del día para tu negocio",
    body: "Ve lo cobrado, las propinas y lo pendiente del día, y descarga tu corte en CSV.",
  },
  {
    icon: BadgePercent,
    title: "Sin comisiones",
    body: "Mandar y cobrar con CoDi no te cuesta nada.",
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
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
