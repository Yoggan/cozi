/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import { canShareRequest } from "./request-tools";

const now = 1_800_000_000_000;

const open = {
  p2pKind: "request",
  direction: "in",
  status: "awaiting_payment",
  expiresAt: now + 60_000,
  customer: {},
} as const;

void it("offers the sharing tools to the requester of an open Request with no payer", () => {
  assert.equal(canShareRequest(open, now), true);
  assert.equal(canShareRequest({ ...open, status: "draft" }, now), true);
});

void it("stops offering them once the deadline passes, even before the server says so", () => {
  assert.equal(canShareRequest(open, now + 60_000), false);
  assert.equal(canShareRequest({ ...open, status: "expired" }, now), false);
});

void it("keeps a Request with no expiry shareable", () => {
  assert.equal(canShareRequest({ ...open, expiresAt: 0 }, now), true);
});

void it("never offers them to the payer, on an assigned or settled Request, or on a transfer", () => {
  assert.equal(canShareRequest({ ...open, direction: "out" }, now), false);
  assert.equal(canShareRequest({ ...open, customer: { handle: "beto" } }, now), false);
  assert.equal(canShareRequest({ ...open, status: "paid" }, now), false);
  assert.equal(canShareRequest({ ...open, p2pKind: "send" }, now), false);
});
