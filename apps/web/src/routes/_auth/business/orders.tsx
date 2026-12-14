import { buttonVariants } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { BusinessOrderList } from "@/components/business-order-list";
import { Empty, Page } from "@/components/cozi";
import { sellerOrderLabels } from "../../../../../shared/business-orders";
import { useProfile } from "@/lib/profile";

export const Route = createFileRoute("/_auth/business/orders")({ component: Orders });

function Orders() {
  const { business, refundAccess } = useProfile();

  const [{ filter, asOf }, setFilter] = useState<{
    filter: string;
    asOf: number;
  }>(() => ({ filter: "", asOf: Date.now() }));

  const currentFilter = filter === "refund_action" && !refundAccess?.enabled ? "" : filter;

  return (
    <Page title="Pedidos" wide>
      {business ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="field">
              Estado
              <select
                className="field-control"
                value={currentFilter}
                onChange={(event) => {
                  const value = event.target.value;
                  setFilter({ filter: value, asOf: Date.now() });
                }}
              >
                <option value="">Todos</option>
                {refundAccess?.enabled && <option value="refund_action">Acción necesaria</option>}
                {Object.entries(sellerOrderLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <Link to="/business/new-order" className={buttonVariants()}>
              Nuevo pedido
            </Link>
          </div>
          <BusinessOrderList
            businessId={business._id}
            orderStatus={isOrderStatus(currentFilter) ? currentFilter : undefined}
            refundActionNeeded={currentFilter === "refund_action" || undefined}
            asOf={asOf}
          />
        </>
      ) : (
        <Empty>Crea tu negocio para gestionar pedidos.</Empty>
      )}
    </Page>
  );
}

function isOrderStatus(value: string): value is keyof typeof sellerOrderLabels {
  return Object.hasOwn(sellerOrderLabels, value);
}
