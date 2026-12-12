import { MIN_ORDER_CENTS } from "../../packages/backend/convex/lib/orderAmount";

export const BUSINESS_SUMMARY_LIMIT = 50;

export const sellerOrderLabels = {
  draft: "Por cobrar",
  awaiting_payment: "Pago pendiente",
  paid: "Pagado",
  fulfilled: "Entregado",
  cancelled: "Cancelado",
  expired: "Vencido",
};

export const buyerOrderLabels: typeof sellerOrderLabels = {
  ...sellerOrderLabels,
  draft: "Por pagar",
};

type SummaryOrder = { status: keyof typeof sellerOrderLabels; totalCents: number };

export function businessSummary(orders: ReadonlyArray<SummaryOrder>) {
  const collected = orders.filter(({ status }) => status === "paid" || status === "fulfilled");

  const pending = orders.filter(
    ({ status }) => status === "draft" || status === "awaiting_payment",
  );

  const range = orders.length === 1 ? "Último pedido" : `Últimos ${orders.length} pedidos`;

  return {
    caption: orders.length ? `${range} · Antes de reembolsos` : "Aún no hay pedidos",
    collectedCents: collected.reduce((sum, order) => sum + order.totalCents, 0),
    pendingCents: pending.reduce((sum, order) => sum + order.totalCents, 0),
    pendingLabel: pending.length === 1 ? "1 pedido" : `${pending.length} pedidos`,
  };
}

export function orderCustomerName(
  customer: { name?: string | null; handle?: string | null },
  channel: string,
) {
  const name = [customer.name, customer.handle ? `@${customer.handle}` : null]
    .filter(Boolean)
    .join(" · ");

  return name || (channel === "pos" ? "Pedido de mostrador" : "Sin cliente asignado");
}

export function businessOrderText(order: {
  status: keyof typeof sellerOrderLabels;
  channel: string;
  customerName: string | null;
  customerHandle: string | null;
  itemCount: number;
}) {
  return {
    customer: orderCustomerName(
      { name: order.customerName, handle: order.customerHandle },
      order.channel,
    ),
    status: sellerOrderLabels[order.status],
    items: order.itemCount === 1 ? "1 artículo" : `${order.itemCount} artículos`,
  };
}

export function counterOrderGuidance(
  itemCount: number,
  subtotalCents: number,
  tipCents: number | null,
) {
  if (itemCount === 0) {
    return "Agrega al menos un producto para crear el pedido.";
  }

  if (subtotalCents < MIN_ORDER_CENTS) {
    return "El pedido debe sumar al menos $1.00 MXN antes de la propina.";
  }

  if (tipCents === null) {
    return "Corrige la propina o deja el campo vacío.";
  }

  return null;
}

export function isSoldOut(stock: number | null) {
  return stock !== null && stock <= 0;
}

export function stockLabel(stock: number | null) {
  if (stock === null) {
    return "Sin límite de inventario";
  }

  if (isSoldOut(stock)) {
    return "Agotado";
  }

  return stock === 1 ? "1 disponible" : `${stock} disponibles`;
}
