type PersonalPayment = {
  kind: "send" | "request";
  status: "draft" | "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired";
  /** The order's CoDi presentation kind, so detail status matches the payment panel. */
  codi?: "closed" | "confirming" | "charge" | "active";
} & ({ fromViewer: boolean } | { direction: "in" | "out" });

const titles = {
  send: { mine: "Tu envío", theirs: "Envío para ti" },
  request: { mine: "Tu cobro", theirs: "Cobro para ti" },
};

const closedLabels = { fulfilled: "Completado", cancelled: "Cancelado", expired: "Vencido" };

/** Activity, order details and chat all describe the payment from the viewer's side. */
export function personalPaymentText(order: PersonalPayment) {
  const viewerReceives =
    "direction" in order
      ? order.direction === "in"
      : (order.kind === "request") === order.fromViewer;

  const fromViewer = order.kind === "request" ? viewerReceives : !viewerReceives;
  const title = titles[order.kind][fromViewer ? "mine" : "theirs"];

  let status: string;

  if (
    order.status === "awaiting_payment" ||
    order.codi === "active" ||
    order.codi === "confirming"
  ) {
    status = "Pago pendiente";
  } else if (order.status === "draft") {
    status = viewerReceives
      ? order.kind === "request"
        ? "Esperando pago"
        : "Pendiente"
      : "Por pagar";
  } else if (order.status === "paid") {
    status = viewerReceives ? "Recibido" : "Pagado";
  } else {
    status = closedLabels[order.status];
  }

  const settled = order.status === "paid" || order.status === "fulfilled";
  const sign = settled ? (viewerReceives ? "+" : "−") : "";

  return { title, status, received: settled && viewerReceives, sign };
}
