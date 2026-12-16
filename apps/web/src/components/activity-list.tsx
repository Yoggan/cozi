import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { Link } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { usePaginatedQuery } from "convex-helpers/react";
import { ArrowDownLeftIcon, ArrowUpRightIcon } from "@phosphor-icons/react";

import { Empty, Loading } from "@/components/cozi";
import { dateTime, money } from "@/lib/cozi";
import { personalPaymentText } from "../../../shared/payment-bubble";

export type Direction = "all" | "in" | "out";

const PAGE_SIZE = 20;

export function RecentActivity({ limit }: { limit: number }) {
  const items = useQuery(api.p2p.listActivity, { limit });

  return items ? <ActivityRows items={items} /> : <Loading />;
}

export default function ActivityList({ direction }: { direction: Direction }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.p2p.listActivityPage,
    direction === "all" ? {} : { direction },
    { initialNumItems: PAGE_SIZE },
  );

  const tests = usePaginatedQuery(api.p2p.listTestTransfers, direction === "all" ? {} : "skip", {
    initialNumItems: 10,
  });

  const showTests = direction === "all" && tests.results.length > 0;

  if (status === "LoadingFirstPage") {
    return <Loading />;
  }

  return (
    <>
      {showTests ? (
        <section className="grid gap-3 rounded-2xl border p-4">
          <h2 className="font-semibold">Pruebas</h2>
          {tests.results.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3">
              <div>
                {row.incoming ? "De" : "Para"} @{row.handle}
                <p className="text-sm text-muted-foreground">{dateTime(row.createdAt)}</p>
              </div>
              <strong className="tabular-nums">{money(row.amountCents)}</strong>
            </div>
          ))}
          {tests.status === "CanLoadMore" ? (
            <Button variant="secondary" onClick={() => tests.loadMore(10)}>
              Ver más pruebas
            </Button>
          ) : null}
        </section>
      ) : null}
      {showTests && results.length === 0 && status === "Exhausted" ? null : results.length > 0 ||
        status === "Exhausted" ? (
        <ActivityRows
          items={results}
          emptyMessage={
            direction === "all"
              ? "Tus envíos y cobros aparecerán aquí."
              : "No hay movimientos con este filtro."
          }
        />
      ) : (
        <Empty>
          No encontramos coincidencias en los movimientos revisados. Carga más para seguir buscando.
        </Empty>
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button
          className="self-start"
          variant="secondary"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(PAGE_SIZE)}
        >
          {status === "LoadingMore" ? "Cargando…" : "Cargar más movimientos"}
        </Button>
      ) : null}
    </>
  );
}

export function ActivityRows({
  items,
  emptyMessage = "Tus envíos y cobros aparecerán aquí.",
}: {
  items: FunctionReturnType<typeof api.p2p.listActivity>;
  emptyMessage?: string;
}) {
  if (items.length === 0) {
    return <Empty>{emptyMessage}</Empty>;
  }

  return (
    <ul className="panel divide-y py-0 sm:py-0">
      {items.map((item) => {
        const payment = personalPaymentText(item);
        const Icon = item.direction === "in" ? ArrowDownLeftIcon : ArrowUpRightIcon;

        return (
          <li key={item.publicId}>
            <Link
              to="/order/$publicId"
              params={{ publicId: item.publicId }}
              className="list-row rounded-sm max-sm:gap-2"
            >
              <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted">
                  <Icon aria-hidden="true" className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="line-clamp-2 wrap-anywhere font-semibold">
                    {item.counterpartHandle ? `@${item.counterpartHandle}` : item.counterpartName}
                  </p>
                  <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                    {payment.title}
                    {item.note && ` · ${item.note}`}
                  </p>
                  <p className="text-xs text-muted-foreground">{dateTime(item.createdAt)}</p>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <span
                  className={`amount whitespace-nowrap max-sm:text-sm ${payment.received ? "text-success" : ""}`}
                >
                  {`${payment.sign}${money(item.amountCents)}`}
                </span>
                <p className="text-xs text-muted-foreground">{payment.status}</p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
