import assert from "node:assert/strict";
import { it } from "node:test";

import { conversationPreview } from "../../../shared/conversation.ts";

void it("gives a thread without written messages a useful description of its contents", () => {
  const thread = { lastMessage: null, order: null, business: null };
  assert.equal(conversationPreview(thread), "Ver pagos y mensajes");
  assert.equal(
    conversationPreview({ ...thread, order: { isBusinessOrder: true } }),
    "Ver pedido y mensajes",
  );
  assert.equal(conversationPreview({ ...thread, business: { name: "Café" } }), "Café");
  assert.equal(conversationPreview({ ...thread, lastMessage: { text: "¡Gracias!" } }), "¡Gracias!");
});
