import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { Button } from "@cozi/ui/components/button";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { usePaginatedQuery } from "convex-helpers/react";

import { Amount, Empty, Loading } from "@/components/cozi";
import type { sellerOrderLabels } from "../../../shared/business-orders";
import { businessOrderText } from "../../../shared/business-orders";
import { dateTime, paid } from "@/lib/cozi";
import { refundOutcome } from "../../../shared/refund-order";

type Status = keyof typeof sellerOrderLabels;

const PAGE_SIZE = 20;

export function RecentBusinessOrders({
  businessId,
  limit,
}: {
  businessId: Id<"businesses">;
  limit: number;
}) {
  const orders = useQuery(api.orders.listBusinessOrders, { businessId, limit });

  return orders ? <BusinessOrderRows orders={orders} /> : <Loading />;
}

export function BusinessOrderList({
  businessId,
  orderStatus,
  refundActionNeeded,
  asOf,
}: {
  businessId: Id<"businesses">;
  orderStatus?: Status;
  refundActionNeeded?: boolean;
  asOf: number;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.orders.listBusinessOrdersPage,
    { businessId, status: orderStatus, refundActionNeeded, asOf },
    { initialNumItems: PAGE_SIZE },
  );

  if (status === "LoadingFirstPage") {
    return <Loading />;
  }

  return (
    <>
      {results.length > 0 || status === "Exhausted" ? (
        <BusinessOrderRows
          orders={results}
          emptyMessage={
            refundActionNeeded
              ? "No hay pedidos que requieran tu acción."
              : orderStatus
                ? "No hay pedidos con este estado."
                : "No hay pedidos para mostrar."
          }
        />
      ) : (
        <Empty>
          No encontramos coincidencias en los pedidos revisados. Carga más para seguir buscando.
        </Empty>
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button
          className="self-start"
          variant="secondary"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(PAGE_SIZE)}
        >
          {status === "LoadingMore" ? "Cargando…" : "Cargar más pedidos"}
        </Button>
      ) : null}
    </>
  );
}

function BusinessOrderRows({
  orders,
  emptyMessage = "No hay pedidos para mostrar.",
}: {
  orders: FunctionReturnType<typeof api.orders.listBusinessOrders>;
  emptyMessage?: string;
}) {
  if (!orders.length) {
    return <Empty>{emptyMessage}</Empty>;
  }

  return (
    <ul className="panel divide-y py-0 sm:py-0">
      {orders.map((order) => {
        const display = businessOrderText(order);
        const refund = refundOutcome(order.financialStatus);

        return (
          <li key={order.publicId}>
            <Link
              to="/order/$publicId"
              params={{ publicId: order.publicId }}
              className="list-row rounded-sm"
            >
              <div className="min-w-0">
                <p className="line-clamp-2 break-words font-bold">{display.customer}</p>
                <p className="text-sm text-muted-foreground">{display.items}</p>
                <p className="text-xs text-muted-foreground">{dateTime(order.createdAt)}</p>
                {order.refundActionNeeded && (
                  <p className="mt-1 text-xs font-semibold text-foreground">Acción necesaria</p>
                )}
              </div>
              <div className="max-w-[45%] shrink-0 text-right">
                <Amount
                  cents={order.totalCents}
                  className={paid(order.status) && !refund ? "text-success" : ""}
                />
                <p className="text-xs text-muted-foreground">{display.status}</p>
                {refund && <p className="mt-1 text-xs">{refund}</p>}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
