import { expect, test } from "vitest";

import { parsePeyWebhook } from "./webhook";

test("reads Pey's flat CoDi payload amount in pesos as exact centavos", () => {
  for (const [amount, cents] of [
    [0.01, 1],
    [0.29, 29],
    [19.99, 1999],
    [333.33, 33_333],
    [1234.56, 123_456],
    [150, 15_000],
  ] as const) {
    const event = parsePeyWebhook(
      {
        type: "codi.qr.payment_received",
        amount,
        codiQrId: "35a13c183a",
        transactionId: "01M3QR8H0RH0XBCKYYD242YXNV",
        datePaid: 1_790_724_818,
      },
      "hash",
      "msg_1",
    );

    expect(event).toMatchObject({
      eventId: "msg_1",
      status: "succeeded",
      amountCents: cents,
      transactionId: "01M3QR8H0RH0XBCKYYD242YXNV",
      paidAt: 1_790_724_818 * 1000,
      references: ["35a13c183a", "01M3QR8H0RH0XBCKYYD242YXNV"],
    });
  }
});
