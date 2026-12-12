/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import { contactLabel, handleGuidance } from "../../shared/identity";

void it("distinguishes a saved nickname and a recent person with the same name by full handle", () => {
  const contact = { nickname: "Ana", displayName: "Ana López", handle: "ana_lopez_del_centro" };
  assert.equal(contactLabel({ ...contact, source: "saved" }), "Ana, @ana_lopez_del_centro");
  assert.equal(
    contactLabel({ ...contact, nickname: null, source: "recent" }),
    "Ana López, @ana_lopez_del_centro, reciente",
  );
});

void it("explains why saving is unavailable without promising a handle is free", () => {
  assert.match(handleGuidance("", false), /3 a 20/);
  assert.equal(handleGuidance("ab", false), "Escribe al menos 3 caracteres después de la @.");
  assert.match(handleGuidance("ana!", false), /sin acentos/);
  assert.match(handleGuidance("ana", true), /permanente/);
  assert.doesNotMatch(handleGuidance("ana", true), /disponible/);
});
