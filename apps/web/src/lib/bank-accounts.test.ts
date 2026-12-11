import assert from "node:assert/strict";
import { it } from "node:test";

import { bankAccountState } from "./bank-accounts.ts";

const base = {
  isActive: false,
  status: "verified" as const,
  ownership: null,
  removedReason: null,
  frozen: false,
};

await it("a verified CLABE without ownership check invites Comprobar", () => {
  const state = bankAccountState({ ...base, ownership: "pending" });

  assert.equal(state.label, "Sin comprobar");
  assert.match(state.detail ?? "", /No recibe pagos/);
  assert.match(state.detail ?? "", /\$0\.01/);
  assert.equal(state.canCheck, true);
  assert.equal(state.canRecapture, false);
});

await it("a CLABE still pending at Banxico waits in review before any check", () => {
  const state = bankAccountState({ ...base, status: "pending", ownership: "pending" });

  assert.equal(state.label, "En revisión");
  assert.match(state.detail ?? "", /1 a 5 días hábiles/);
  assert.equal(state.canCheck, false);
  assert.equal(state.canRefresh, true);
});

await it("a legacy CLABE pending at Banxico is also in review", () => {
  const state = bankAccountState({ ...base, status: "pending" });

  assert.equal(state.label, "En revisión");
  assert.equal(state.canRefresh, true);
});

await it("a CLABE rejected by Banxico can never be checked and asks to capture another", () => {
  const state = bankAccountState({
    ...base,
    status: "rejected",
    ownership: "pending",
  });

  assert.equal(state.label, "Rechazada");
  assert.match(state.detail ?? "", /Captúrala de nuevo/);
  assert.equal(state.canCheck, false);
  assert.equal(state.canRecapture, true);
  assert.equal(state.canRefresh, false);
});

await it("a rejected check asks to capture the CLABE again", () => {
  const state = bankAccountState({
    ...base,
    status: "rejected",
    ownership: "rejected",
  });

  assert.equal(state.label, "Rechazada");
  assert.match(state.detail ?? "", /3 intentos/);
  assert.match(state.detail ?? "", /Captúrala de nuevo/);
  assert.equal(state.canRecapture, true);
  assert.equal(state.canCheck, false);
});

await it("a disabled account offers no actions", () => {
  const state = bankAccountState({ ...base, status: "disabled", ownership: "pending" });

  assert.equal(state.label, "Deshabilitada");
  assert.equal(state.canCheck, false);
  assert.equal(state.canRecapture, false);
  assert.equal(state.canRefresh, false);
});

await it("removed and frozen accounts offer no payment actions, even if verified", () => {
  for (const account of [
    { ...base, status: "disabled" as const, removedReason: "claimed_elsewhere" as const },
    { ...base, removedReason: "not_me" as const },
    { ...base, status: "disabled" as const, removedReason: "support" as const },
    { ...base, frozen: true },
  ]) {
    const state = bankAccountState(account);

    assert.ok(["Quitada", "Bloqueada"].includes(state.label));
    assert.equal(state.canCheck, false);
    assert.equal(state.canRecapture, false);
    assert.equal(state.canRefresh, false);
    assert.ok(state.detail);
  }
});

await it("not me no longer claims the CLABE is blocked for everyone", () => {
  const state = bankAccountState({ ...base, removedReason: "not_me" });

  assert.doesNotMatch(state.detail ?? "", /bloqueamos esa CLABE/);
  assert.match(state.detail ?? "", /caso con soporte/);
});

await it("an active account stays Activa over its plain status", () => {
  const state = bankAccountState({ ...base, isActive: true, ownership: "confirmed" });

  assert.equal(state.label, "Activa");
  assert.equal(state.canCheck, false);
});
