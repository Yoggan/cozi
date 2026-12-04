import type { RefundPrototypeVariantProps } from "./types";

const audience = {
  buyer: "Comprador",
  seller: "Vendedor",
  support: "Soporte",
};

/** Throwaway prototype. The receipt stays first, with refund actions in the same flow. */
export function VariantA({
  role,
  orderId,
  amount,
  status,
  summary,
  actions,
  history,
}: RefundPrototypeVariantProps) {
  return (
    <article className="overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <header className="space-y-5 px-5 py-6 sm:px-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">Detalle del pedido</p>
          <p className="text-xs text-muted-foreground">Vista de {audience[role].toLowerCase()}</p>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight">Pedido {orderId}</h2>
            <p className="mt-1 text-sm text-muted-foreground">Pago original</p>
          </div>
          <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">
            {amount}
          </p>
        </div>
      </header>

      <section
        aria-label="Reembolso"
        className="border-t border-dashed border-border px-5 py-5 sm:px-7"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 className="text-base font-semibold">Reembolso</h3>
          <p aria-live="polite" className="text-sm font-medium text-muted-foreground">
            {status}
          </p>
        </div>
        <div className="mt-3 space-y-4">
          {summary}
          {actions}
        </div>
      </section>

      <section
        aria-label="Historial"
        className="border-t border-border bg-muted/30 px-5 py-5 sm:px-7"
      >
        <h3 className="mb-3 text-sm font-semibold">Actividad del pedido</h3>
        {history}
      </section>
    </article>
  );
}
