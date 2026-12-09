type BubbleOrder = {
  kind: "send" | "request";
  fromViewer: boolean;
  status: "draft" | "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired";
};

const titles = {
  send: { mine: "Tu envío", theirs: "Envío para ti" },
  request: { mine: "Tu cobro", theirs: "Cobro para ti" },
};

const closedLabels = { fulfilled: "Completado", cancelled: "Cancelado", expired: "Vencido" };

/** Chat bubble title and status for a payment, from the viewer's side. */
export function paymentBubbleText(order: BubbleOrder) {
  // A request is received by whoever started it; a send by the other side.
  const viewerReceives = (order.kind === "request") === order.fromViewer;
  const title = titles[order.kind][order.fromViewer ? "mine" : "theirs"];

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

  return { title, status, viewerReceives };
}
