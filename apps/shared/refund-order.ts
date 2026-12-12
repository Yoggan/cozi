export const requestStatus = {
  awaiting_seller: "Esperando respuesta del vendedor",
  awaiting_buyer: "Esperando respuesta del comprador",
  support_review: "En revisión por Soporte",
  refund_due: "Aprobada",
  closed_alternative_accepted: "Alternativa aceptada",
  closed_without_confirmation: "Cerrada sin confirmación",
  closed_support_denied: "Denegada por Soporte",
  resolved_refunded: "Resuelta con reembolso",
};

export const refundStatus = {
  approved: "Pendiente de instrucciones de Soporte",
  awaiting_seller_action: "Esperando autorización del vendedor",
  processing: "Transferencia en proceso",
  sent: "Reembolso enviado",
  refunded: "Reembolsado",
};

export const customerRefundStatus = {
  ...refundStatus,
  sent: "Reembolso enviado · Recepción por confirmar",
  refunded: "Recepción del reembolso confirmada",
};

export function refundOutcome(status: "unpaid" | "paid" | "refund_sent" | "refunded") {
  if (status === "refund_sent") {
    return customerRefundStatus.sent;
  }

  return status === "refunded" ? customerRefundStatus.refunded : null;
}

export function evidenceRejectionMessage(status: keyof typeof requestStatus | null) {
  return status
    ? `No se guardaron los cambios. Estado de la solicitud: ${requestStatus[status]}.`
    : "No se guardaron los cambios. El caso de reembolso no está abierto.";
}

export const requestReasons = {
  incomplete_order: "Pedido incompleto",
  order_not_received: "Pedido no recibido",
  incorrect_order: "Pedido incorrecto",
  quality_issue: "Problema de calidad",
  other: "Otro motivo",
};

export const declineReasons = {
  order_delivered_as_agreed: "El pedido se entregó según lo acordado",
  issue_already_resolved: "El problema ya se resolvió",
  other: "Otro motivo",
};

export const alternatives = {
  deliver_missing_items: "Entregar los artículos faltantes",
  replace_items: "Reemplazar los artículos",
  correct_order: "Corregir el pedido",
};

export const approveReasons = {
  order_issue_confirmed: "Problema con el pedido confirmado",
  seller_refund_confirmed: "Reembolso del vendedor confirmado",
};

export const denyReasons = {
  claim_not_supported: "La evidencia no respalda la solicitud",
  issue_already_resolved: "El problema ya se resolvió",
  refund_ineligible: "El pago no admite reembolso",
};

export const events = {
  submitted: "Solicitud enviada",
  seller_declined: "El vendedor rechazó la solicitud",
  seller_approved: "El vendedor aprobó el reembolso",
  seller_deadline_elapsed: "Venció el plazo de respuesta del vendedor",
  alternative_proposed: "El vendedor propuso una alternativa",
  alternative_accepted: "El comprador aceptó la alternativa",
  buyer_rejected_alternative: "El comprador rechazó la alternativa",
  alternative_reminder_issued: "Recordatorio para responder a la alternativa",
  alternative_closed_without_confirmation: "Solicitud cerrada sin confirmación",
  reopened_after_silence: "Solicitud reabierta para Soporte",
  seller_linked_refund: "El vendedor vinculó un reembolso para revisión",
  support_approved: "Soporte aprobó la solicitud",
  support_denied: "Soporte denegó la solicitud",
  refund_received: "Solicitud resuelta con reembolso",
  settlement_changed: "El pago original cambió",
  approved: "Reembolso registrado",
  instruction_available: "Instrucciones de autorización disponibles",
  seller_action_overdue: "Autorización del vendedor vencida",
  seller_action_completed: "El vendedor autorizó el reembolso",
  provider_delayed: "Soporte está dando seguimiento a la transferencia",
  transfer_sent: "Reembolso enviado",
  receipt_reminder_issued: "Recordatorio para confirmar la recepción",
  receipt_deadline_elapsed: "Soporte está verificando la recepción",
  buyer_reported_nonreceipt: "El comprador reportó que no recibió el reembolso",
  receipt_confirmed: "Recepción del reembolso confirmada",
};

type Event = { kind: keyof typeof events; at: number };

type ActivityItem = { label: string; at: number; record?: "Solicitud" | "Reembolso" };

export function orderActivity(
  order: {
    createdAt: number;
    paidAt: number | null;
    fulfilledAt: number | null;
    cancelledAt: number | null;
  },
  request: { timeline: Array<Event> } | null,
  refund: { timeline: Array<Event> } | null,
): Array<ActivityItem> {
  return [
    { label: "Pedido creado", at: order.createdAt },
    ...(order.paidAt ? [{ label: "Pago original confirmado", at: order.paidAt }] : []),
    ...(order.fulfilledAt ? [{ label: "Pedido entregado", at: order.fulfilledAt }] : []),
    ...(order.cancelledAt ? [{ label: "Pedido cancelado", at: order.cancelledAt }] : []),
    ...refundActivity(request, refund),
  ].sort((a, b) => b.at - a.at);
}

export function refundActivity(
  request: { timeline: Array<Event> } | null,
  refund: { timeline: Array<Event> } | null,
): Array<ActivityItem> {
  const history: Array<ActivityItem> = [
    ...(request?.timeline.map(({ kind, at }) => ({
      label: events[kind],
      at,
      record: "Solicitud" as const,
    })) ?? []),
    ...(refund?.timeline.map(({ kind, at }) => ({
      label: events[kind],
      at,
      record: "Reembolso" as const,
    })) ?? []),
  ];

  return history.sort((a, b) => b.at - a.at);
}

export const maxEvidenceBytes = 1024 * 1024;
export const imageTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export const privateTypes = [...imageTypes, "application/pdf"] as const;

export function isFileType<T extends string>(types: ReadonlyArray<T>, type: string): type is T {
  return types.some((allowed) => allowed === type);
}

export function hasOption<T extends string>(options: Record<T, string>, key: string): key is T {
  return Object.hasOwn(options, key);
}
