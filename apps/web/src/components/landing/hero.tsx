import { WaitlistForm } from "@/components/waitlist-form";

export function Hero({ signupAvailable }: { signupAvailable: boolean | undefined }) {
  return (
    <section
      id="inicio"
      aria-labelledby="inicio-title"
      className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-8"
    >
      <div className="grid items-center gap-8 rounded-[2rem] bg-brand p-6 text-brand-foreground sm:p-12 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:p-16">
        <div className="min-w-0 space-y-6">
          <h1
            id="inicio-title"
            className="text-[clamp(2.5rem,5vw,4.4rem)] leading-[1.02] font-extrabold tracking-[-0.05em] text-balance"
          >
            Paga y cobra con tu @handle.
          </h1>
          <p className="max-w-[46ch] text-lg leading-relaxed text-brand-foreground/90">
            Manda y recibe dinero por CoDi directo a tu banco, sin comisiones y sin compartir tu
            CLABE.
          </p>
          <div id="lista" className="scroll-mt-6" tabIndex={-1}>
            {signupAvailable === false ? (
              <p>La lista de espera abrirá pronto.</p>
            ) : (
              <WaitlistForm disabled={signupAvailable === undefined} />
            )}
          </div>
          <a
            href="#como-funciona"
            className="inline-block rounded-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            Cómo funciona
          </a>
        </div>
        <img
          src="/cozi-app-home.webp"
          alt="Inicio de Cozi en el tema Negro, con el @handle, los movimientos y la navegación inferior."
          width={780}
          height={1688}
          className="mx-auto block h-auto w-full max-w-[300px] rounded-3xl ring-1 ring-brand-foreground/10"
        />
      </div>
    </section>
  );
}
