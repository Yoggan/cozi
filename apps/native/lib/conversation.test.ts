/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import { messagesTabLabel } from "../../shared/conversation";

void it("announces the full unread total once, including counts above the visual badge limit", () => {
  assert.equal(messagesTabLabel(0), "Mensajes");
  assert.equal(messagesTabLabel(1), "Mensajes, 1 mensaje sin leer");
  assert.equal(messagesTabLabel(12), "Mensajes, 12 mensajes sin leer");
});
