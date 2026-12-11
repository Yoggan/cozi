/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  bankAccountActionLabel,
  bankAccountBadge,
  bankAccountDestination,
  bankAccountState,
  bankAccountStatusLine,
  canCheckOwnership,
  formatMexicanPhone,
} from "./bank-account-state";
import type { BankAccountView } from "./bank-account-state";

function account(overrides: Partial<BankAccountView>): BankAccountView {
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SAFETY: id opaco de Convex; la lógica solo compara ids.
    _id: "account_1" as BankAccountView["_id"],
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana López",
    institution: "STP",
    status: "verified",
    providerStatus: "ACTIVE",
    errorMessage: null,
    ownership: "confirmed",
    ownershipAttempts: 0,
    ownershipLastMismatch: false,
    removedReason: null,
    frozen: false,
    isActive: true,
    canActivate: false,
    createdAt: 1,
    verifiedAt: 2,
    lastCheckedAt: null,
    ...overrides,
  };
}

void describe("bank-account-state", () => {
  void it("una cuenta nueva sin comprobar no recibe pagos y se puede comprobar", () => {
    const pending = account({ ownership: "pending", isActive: false });

    assert.equal(bankAccountState(pending), "checking");
    assert.equal(canCheckOwnership(pending), true);
    assert.equal(bankAccountStatusLine(pending), "Sin comprobar · no recibe pagos");
    assert.equal(bankAccountBadge(pending).tone, "warning");
    assert.equal(bankAccountActionLabel(pending), "Comprobar");
    assert.equal(bankAccountDestination(pending), "ownership");
  });

  void it("una CLABE esperando a Banxico no se puede comprobar todavía", () => {
    const activating = account({ ownership: "pending", status: "pending", isActive: false });

    assert.equal(bankAccountState(activating), "activation");
    assert.equal(canCheckOwnership(activating), false);
    assert.equal(bankAccountActionLabel(activating), "Ver progreso");
  });

  void it("tres pagos desde otra cuenta la rechazan y piden capturarla de nuevo", () => {
    const rejected = account({
      ownership: "rejected",
      status: "rejected",
      ownershipAttempts: 3,
      ownershipLastMismatch: true,
      isActive: false,
    });

    assert.equal(bankAccountState(rejected), "rejected");
    assert.equal(canCheckOwnership(rejected), false);
    assert.equal(bankAccountStatusLine(rejected), "No pudimos comprobar esta cuenta");
    assert.equal(bankAccountActionLabel(rejected), "Capturar de nuevo");
  });

  void it("quitada, bloqueada o deshabilitada no ofrece acciones de cobro", () => {
    for (const overrides of [
      { removedReason: "claimed_elsewhere" },
      { removedReason: "frozen", frozen: true },
      { status: "disabled" },
    ] satisfies Array<Partial<BankAccountView>>) {
      const blocked = account({ ...overrides, isActive: false });

      assert.equal(canCheckOwnership(blocked), false);
      assert.equal(bankAccountActionLabel(blocked), null);
    }
  });

  void it("una CLABE congelada se ve bloqueada, no quitada, y abre su detalle", () => {
    const frozen = account({ removedReason: "frozen", frozen: true, isActive: false });

    assert.equal(bankAccountState(frozen), "frozen");
    assert.equal(bankAccountBadge(frozen).label, "Bloqueada");
    assert.equal(bankAccountStatusLine(frozen), "Bloqueada por seguridad · no recibe pagos");
    assert.equal(bankAccountDestination(frozen), "status");
  });

  void it("una cuenta quitada abre su detalle en lugar de ofrecer comprobarla", () => {
    const removed = account({ removedReason: "claimed_elsewhere", isActive: false });

    assert.equal(bankAccountState(removed), "removed");
    assert.equal(bankAccountBadge(removed).label, "Quitada");
    assert.equal(bankAccountDestination(removed), "status");
  });

  void it("una cuenta heredada comprobada y activa se ve como activa", () => {
    const legacy = account({ ownership: null });

    assert.equal(bankAccountState(legacy), "active");
    assert.equal(bankAccountBadge(legacy).label, "Activa");
  });

  void it("el teléfono se muestra en formato de México", () => {
    assert.equal(formatMexicanPhone("5512345678"), "+52 55 1234 5678");
    assert.equal(formatMexicanPhone("+52 55 1234 5678"), "+52 55 1234 5678");
    assert.equal(formatMexicanPhone(""), "");
  });
});
