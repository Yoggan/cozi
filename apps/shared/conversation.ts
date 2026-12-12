export function unreadLabel(count: number) {
  return count === 1 ? "1 mensaje sin leer" : `${count} mensajes sin leer`;
}

export function messagesTabLabel(unread: number) {
  return unread > 0 ? `Mensajes, ${unreadLabel(unread)}` : "Mensajes";
}

export function conversationPreview(thread: {
  lastMessage: { text: string } | null;
  order: { isBusinessOrder: boolean } | null;
  business: { name: string } | null;
}) {
  if (thread.lastMessage) {
    return thread.lastMessage.text;
  }

  if (thread.order?.isBusinessOrder) {
    return "Ver pedido y mensajes";
  }

  return thread.business?.name ?? "Ver pagos y mensajes";
}
