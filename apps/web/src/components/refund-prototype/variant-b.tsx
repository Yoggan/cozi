import type { ReactNode } from "react";

import type { RefundPrototypeVariantProps } from "./types";

const titleByRole = {
  buyer: "Tu reembolso",
  seller: "Gestiona el reembolso",
  support: "Revisa el reembolso",
};

function OrderDisclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-b border-border last:border-b-0">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {title}
        <svg
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
          viewBox="0 0 16 16"
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}

export function VariantB({
  role,
  orderId,
  amount,
  status,
  summary,
  actions,
  history,
}: RefundPrototypeVariantProps) {
  return (
    <article className="mx-auto w-full max-w-lg px-1 pb-8 sm:px-4">
      <header className="space-y-3 px-2 pt-5 pb-7 text-center sm:pt-9 sm:pb-9">
        <p className="text-sm text-muted-foreground">Pedido {orderId}</p>
        <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          {titleByRole[role]}
        </h2>
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
          <span className="font-semibold tabular-nums">{amount}</span>
          <span className="rounded-full bg-muted px-3 py-1 text-muted-foreground">{status}</span>
        </div>
      </header>

      <div className="rounded-2xl bg-card p-4 shadow-sm ring-1 ring-border sm:p-6">{actions}</div>

      <div className="mt-6 border-y border-border">
        <OrderDisclosure title="Detalles del pedido">{summary}</OrderDisclosure>
        <OrderDisclosure title="Historial del reembolso">{history}</OrderDisclosure>
      </div>
    </article>
  );
}
