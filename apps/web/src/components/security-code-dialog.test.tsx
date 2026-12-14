import assert from "node:assert/strict";
import { it } from "node:test";

import { afterVerify, startStep } from "./security-code-dialog.tsx";

void it("starts with a code to the security phone when there is one", () => {
  assert.deepEqual(startStep("confirm", "•••• 1234"), {
    kind: "code",
    purpose: "bankAccount",
    maskedPhone: "•••• 1234",
  });
  assert.deepEqual(startStep("change", "•••• 1234"), {
    kind: "code",
    purpose: "currentPhone",
    maskedPhone: "•••• 1234",
  });
});

void it("asks for a phone first when there is none and walks the change steps", () => {
  assert.deepEqual(startStep("confirm", null), { kind: "phone", purpose: "enroll" });
  assert.deepEqual(afterVerify("currentPhone"), { kind: "phone", purpose: "newPhone" });
  assert.equal(afterVerify("enroll"), "done");
});
