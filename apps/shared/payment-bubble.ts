type PersonalPayment = {
  kind: "send" | "request";
  status: "draft" | "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired";
} & ({ fromViewer: boolean } | { direction: "in" | "out" });

const titles = {
  send: { mine: "Tu envío", theirs: "Envío para ti" },
  request: { mine: "Tu cobro", theirs: "Cobro para ti" },
};

const closedLabels = { fulfilled: "Completado", cancelled: "Cancelado", expired: "Vencido" };

/** Activity, order details and chat all describe the payment from the viewer's side. */
export function personalPaymentText(order: PersonalPayment) {
  const fromViewer =
    "fromViewer" in order
      ? order.fromViewer
      : (order.kind === "request") === (order.direction === "in");

  const viewerReceives = (order.kind === "request") === fromViewer;
  const title = titles[order.kind][fromViewer ? "mine" : "theirs"];

  let status: string;

  if (order.status === "draft" || order.status === "awaiting_payment") {
    if (!viewerReceives) {
      status = "Por pagar";
    } else {
      status = order.kind === "request" ? "Esperando pago" : "Pendiente";
    }
  } else if (order.status === "paid") {
    status = viewerReceives ? "Recibido" : "Pagado";
  } else {
    status = closedLabels[order.status];
  }

  const settled = order.status === "paid" || order.status === "fulfilled";
  const sign = settled ? (viewerReceives ? "+" : "−") : "";

  return { title, status, received: settled && viewerReceives, sign };
}
