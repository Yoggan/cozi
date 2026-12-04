import type { RefundPrototypeVariantProps } from "./types";

const roleNames = {
  buyer: "Comprador",
  seller: "Vendedor",
  support: "Soporte Cozi",
};

export function VariantC({
  role,
  orderId,
  amount,
  status,
  summary,
  actions,
  history,
}: RefundPrototypeVariantProps) {
  return (
    <article className="overflow-hidden rounded-2xl border border-border bg-background text-foreground">
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 bg-slate-950 px-5 py-6 text-white sm:px-7">
        <div className="min-w-0 space-y-1">
          <p className="break-words text-sm text-slate-300">
            Pedido {orderId} <span aria-hidden="true">·</span> {roleNames[role]}
          </p>
          <h2 className="text-2xl font-semibold tracking-tight">Mesa de casos</h2>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <p className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-100">
            {status}
          </p>
          <p className="text-lg font-semibold tabular-nums">{amount}</p>
        </div>
      </header>

      <div className="grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section className="order-2 min-w-0 border-t border-border px-5 py-6 sm:px-7 md:order-1 md:border-t-0">
          <h3 className="text-lg font-semibold tracking-tight">Actividad del caso</h3>
          <div className="relative mt-5 border-l-2 border-border pl-4 sm:pl-5">
            <span
              aria-hidden="true"
              className="absolute -left-[5px] top-0 size-2 rounded-full bg-foreground"
            />
            {history}
          </div>
        </section>

        <aside className="order-1 min-w-0 bg-muted/30 md:order-2 md:border-l md:border-border">
          <div className="border-b border-border px-5 py-6 sm:px-6">
            <h3 className="mb-3 text-lg font-semibold tracking-tight">Acciones del caso</h3>
            {actions}
          </div>
          <div className="px-5 py-5 sm:px-6">
            <h3 className="mb-3 text-sm font-semibold">Datos del pedido</h3>
            {summary}
          </div>
        </aside>
      </div>
    </article>
  );
}
