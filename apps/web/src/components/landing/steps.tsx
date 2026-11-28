const STEPS = [
  {
    title: "Elige tu @",
    body: "Tu @handle es tu cuenta. Compártelo y te pagan.",
  },
  {
    title: "Agrega tu CLABE una sola vez.",
    body: "Vinculas tu banco y ya no la vuelves a escribir.",
  },
  {
    title: "Manda y cobra.",
    body: "Con un toque, a tu gente, sin comisión con CoDi.",
  },
];

export function Steps() {
  return (
    <section id="como-funciona" aria-labelledby="como-funciona-title" className="py-16 sm:py-24">
      <div className="mx-auto w-full max-w-5xl px-4 sm:px-8">
        <p className="text-xs font-semibold uppercase tracking-[0.15em] text-muted-foreground">
          Cómo funciona
        </p>
        <h2 id="como-funciona-title" className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
          Tres pasos y listo.
        </h2>
        <ol className="mt-12 grid gap-4 sm:grid-cols-3 sm:gap-6">
          {STEPS.map((step, index) => (
            <li key={step.title} className="rounded-3xl border bg-card p-6 sm:p-8">
              <p
                aria-hidden="true"
                className="text-sm font-semibold tabular-nums text-muted-foreground"
              >
                {String(index + 1).padStart(2, "0")} —
              </p>
              <h3 className="mt-4 text-xl font-semibold tracking-tight">{step.title}</h3>
              <p className="mt-2 text-base text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
