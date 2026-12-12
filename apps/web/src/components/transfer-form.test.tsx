import assert from "node:assert/strict";
import { it } from "node:test";

import { renderSection } from "./landing/test-utils.tsx";
import { TransferAmountField } from "./transfer-form.tsx";
import { receivingAccountGuidance } from "../../../shared/transfer-guidance.ts";

void it("distinguishes a pending bank check from a missing account", () => {
  const pending = receivingAccountGuidance(true);
  const missing = receivingAccountGuidance(false);

  assert.match(pending.title, /activación/);
  assert.match(pending.detail, /estado/);
  assert.doesNotMatch(pending.detail, /vincula/i);
  assert.match(missing.title, /Vincula/);
  assert.match(missing.detail, /recibir pagos/);
});

void it("announces the recipient-specific minimum and doesn't quote one before lookup", async () => {
  const unknown = await renderSection(<TransferAmountField kind="send" />);
  const known = await renderSection(<TransferAmountField kind="send" minimumCents={1} />);
  assert.doesNotMatch(unknown, /mínimo de/);
  assert.match(known, /Envío mínimo de \$0\.01 MXN\./);
  assert.match(known, /aria-live="polite"/);
  assert.doesNotMatch(known, /\$10\.00/);
});
