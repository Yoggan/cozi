import { buttonVariants } from "@cozi/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";

const QUESTIONS = [
  {
    question: "¿Cobra comisión?",
    answer:
      "No. Mandar y cobrar con CoDi en Cozi no tiene comisión. Lo que mandas es lo que llega.",
  },
  {
    question: "¿Qué es CoDi?",
    answer:
      "Es el sistema de cobros digitales de Banxico. El dinero va de cuenta de banco a cuenta de banco, con un QR o un aviso en tu celular.",
  },
  {
    question: "¿Mi dinero está seguro?",
    answer:
      "Tu dinero se queda en tu banco. Cada pago lo confirmas tú desde la app de tu banco, y los cobros llegan directo a tu CLABE.",
  },
  {
    question: "¿Puedo usarlo para mi negocio?",
    answer:
      "Sí. Con Cozi negocios armas tu catálogo, recibes pedidos, cobras con CoDi y ves el cierre del día.",
  },
  {
    question: "¿Necesito tarjeta?",
    answer: "No. Solo necesitas una cuenta de banco con CLABE. La agregas una sola vez.",
  },
];

export function Faq() {
  return (
    <section id="preguntas" aria-labelledby="preguntas-title" className="py-16 sm:py-24">
      <div className="mx-auto w-full max-w-5xl px-4 sm:px-8">
        <h2 id="preguntas-title" className="text-3xl font-bold tracking-tight sm:text-4xl">
          Preguntas frecuentes.
        </h2>
        <div className="mt-12 grid gap-4">
          {QUESTIONS.map((item) => (
            <details key={item.question} className="group rounded-3xl border bg-card p-6">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-full text-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                {item.question}
                <ChevronDown
                  aria-hidden="true"
                  className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <p className="mt-4 text-base text-muted-foreground sm:text-lg">{item.answer}</p>
            </details>
          ))}
        </div>

        <div
          aria-labelledby="cierre-title"
          role="region"
          className="mt-16 rounded-[2rem] bg-brand px-6 py-16 text-center text-brand-foreground sm:mt-24 sm:px-12"
        >
          <h2 id="cierre-title" className="text-3xl font-bold tracking-tight sm:text-4xl">
            Manda tu primer pago.
          </h2>
          <p className="mt-4 text-base opacity-80 sm:text-lg">
            Tu @handle, tu CLABE y listo. Sin comisiones con CoDi.
          </p>
          <Link to="/dashboard" className={buttonVariants({ size: "lg", className: "mt-8" })}>
            Crea tu cuenta
          </Link>
        </div>
      </div>
    </section>
  );
}

// shortcut: read once per module load, so a server running across New Year shows last year until restart; move into a loader if that matters.
const YEAR = new Date().getFullYear();

export function LandingFooter() {
  return (
    <footer className="border-t">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-2 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <span className="text-2xl font-extrabold tracking-tight text-foreground">cozi</span>
        <p>
          Hecho en México ·{" "}
          <span className="tabular-nums" suppressHydrationWarning>
            {YEAR}
          </span>
        </p>
      </div>
    </footer>
  );
}
