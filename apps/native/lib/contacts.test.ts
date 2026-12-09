/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { filterContacts } from "./contacts";

const contacts = [
  { handle: "sergio", displayName: "Sergio Ramírez", nickname: "Mamá" },
  { handle: "tacos_lupe", displayName: "Tacos Lupe", nickname: null },
  { handle: "ana", displayName: "Ana López", nickname: "Renta" },
];

const handles = (query: string) => filterContacts(contacts, query).map(({ handle }) => handle);

void describe("filterContacts", () => {
  void it("returns every contact in saved order for a blank query", () => {
    assert.deepEqual(handles(""), ["sergio", "tacos_lupe", "ana"]);
    assert.deepEqual(handles("   "), ["sergio", "tacos_lupe", "ana"]);
    assert.deepEqual(handles(" @ "), ["sergio", "tacos_lupe", "ana"]);
  });

  void it("matches handle with or without a leading @", () => {
    assert.deepEqual(handles("TACOS"), ["tacos_lupe"]);
    assert.deepEqual(handles("@tacos"), ["tacos_lupe"]);
  });

  void it("matches name and nickname ignoring case and accents", () => {
    assert.deepEqual(handles("ramirez"), ["sergio"]);
    assert.deepEqual(handles("MAMA"), ["sergio"]);
    assert.deepEqual(handles("lópez"), ["ana"]);
  });

  void it("keeps saved order across multiple matches", () => {
    assert.deepEqual(handles("a"), ["sergio", "tacos_lupe", "ana"]);
    assert.deepEqual(handles("l"), ["tacos_lupe", "ana"]);
  });

  void it("returns nothing when no contact matches and leaves the input untouched", () => {
    const before = structuredClone(contacts);
    assert.deepEqual(handles("zzz"), []);
    assert.deepEqual(contacts, before);
  });
});
