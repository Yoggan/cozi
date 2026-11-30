import { afterEach, expect, test, vi } from "vitest";

import { pey } from "./client";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stubQrTransactions(items: Array<Record<string, unknown>>) {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ items, nextToken: null })),
  );
}

// Pey answers GET /transaction/codi/qr/:id with `{ items, nextToken }`.
test("reads a paid CoDi QR transaction from Pey's paginated items", async () => {
  stubQrTransactions([
    { id: "tx_paid", status: "PAID", amount: 24, paymentMethod: "CODI", datePaid: 1_715_000_000 },
  ]);

  await expect(pey.getCodiCharge("qr_1", { expectedAmountCents: 2400 })).resolves.toMatchObject({
    id: "qr_1",
    status: "succeeded",
    amountCents: 2400,
    transactionId: "tx_paid",
  });
});

test("keeps a CoDi QR pending while Pey lists no paid transaction", async () => {
  stubQrTransactions([{ id: "tx_open", status: "PENDING", amount: 24 }]);
  await expect(pey.getCodiCharge("qr_1")).resolves.toEqual({ id: "qr_1", status: "pending" });

  stubQrTransactions([]);
  await expect(pey.getCodiCharge("qr_1")).resolves.toEqual({ id: "qr_1", status: "pending" });
});

test("charges the order amount in pesos with exact centavos for QR and push", async () => {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");

  const bodies: Array<{ path: string; amount: unknown }> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body: unknown = JSON.parse(String(init?.body));
      bodies.push({
        path: new URL(url).pathname,
        amount: typeof body === "object" && body !== null && "amount" in body ? body.amount : null,
      });

      return Response.json(
        { id: "qr_" + bodies.length, qrString: '{"IDC":"qr_test"}' },
        { status: 201 },
      );
    }),
  );

  for (const amountCents of [1, 10, 1999, 33_333, 36_300, 2_000_000]) {
    for (const method of ["qr", "push"] as const) {
      await pey.createCodiCharge({
        amountCents,
        currency: "MXN",
        description: "Cozi P2P · ABC",
        reference: "abc123",
        bankAccountId: "ba_1",
        method,
        payerPhone: method === "push" ? "5512345678" : undefined,
      });
    }
  }

  expect(bodies.map((body) => body.amount)).toEqual([
    0.01, 0.01, 0.1, 0.1, 19.99, 19.99, 333.33, 333.33, 363, 363, 20_000, 20_000,
  ]);
  expect(bodies.map((body) => body.path)).toEqual(
    Array.from({ length: 6 }, () => ["/codi/qr", "/codi/pn"]).flat(),
  );
});

test("pesos sent to Pey convert back to the same centavos for every amount up to $20,000", () => {
  for (let cents = 1; cents <= 2_000_000; cents += 1) {
    const pesos = cents / 100;

    if (Math.round(pesos * 100) !== cents || !/^\d+(\.\d{1,2})?$/.test(String(pesos))) {
      throw new Error("centavos drift at " + cents);
    }
  }
});
