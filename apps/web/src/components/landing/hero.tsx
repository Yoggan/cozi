import { buttonVariants } from "@cozi/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";

import { Amount, Avatar } from "@/components/cozi";

const ACTIVITY = [
  { handle: "@ana.lu", time: "Hoy, 2:05 p.m.", cents: 125_000, received: true },
  { handle: "@marco.r", time: "Hoy, 11:40 a.m.", cents: 8550, received: false },
  { handle: "@taqueria.lupe", time: "Ayer, 9:12 p.m.", cents: 32_000, received: false },
];

export function Hero() {
  return (
    <section id="inicio" aria-labelledby="inicio-title" className="py-16 sm:py-24">
      <div className="mx-auto grid w-full max-w-5xl items-center gap-12 px-4 sm:px-8 lg:grid-cols-2">
        <div className="flex flex-col items-start gap-6">
          <p className="text-xs font-semibold tracking-[0.15em] text-muted-foreground uppercase">
            Pagos entre personas · México
          </p>
          <h1
            id="inicio-title"
            className="text-4xl font-extrabold tracking-tight text-balance sm:text-6xl"
          >
            Paga y cobra con tu @handle.
          </h1>
          <p className="text-base text-muted-foreground sm:text-lg">
            Manda dinero a tu gente en segundos. Sin comisiones, con CoDi.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link to="/dashboard" className={buttonVariants({ size: "lg" })}>
              Crea tu cuenta
            </Link>
            <a href="#como-funciona" className={buttonVariants({ variant: "ghost", size: "lg" })}>
              Cómo funciona
            </a>
          </div>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <ShieldCheck aria-hidden="true" className="size-5" />
            Sin comisiones · CoDi · Directo a tu CLABE
          </p>
        </div>

        <div
          aria-hidden="true"
          className="mx-auto w-full max-w-xs rounded-[2rem] border bg-card p-4 shadow-sm"
        >
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <p className="text-xs font-medium text-muted-foreground">Recibiste de @ana.lu</p>
            <Amount cents={125_000} className="text-5xl text-success" />
            <p className="text-sm text-muted-foreground">MXN · CoDi · Sin comisión</p>
          </div>
          <ul className="divide-y rounded-3xl border px-4">
            {ACTIVITY.map((row) => (
              <li key={row.handle} className="flex items-center gap-3 py-3">
                <Avatar name={row.handle.slice(1)} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{row.handle}</p>
                  <p className="text-xs text-muted-foreground">{row.time}</p>
                </div>
                <Amount cents={row.cents} className={row.received ? "text-success" : ""} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
