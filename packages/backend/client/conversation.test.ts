import { describe, expect, it } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { conversationItems } from "./conversation";

const message = {
  // SAFETY: This fixture ID is only compared as an opaque string and never sent to Convex.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  messageId: "message" as Id<"messages">,
  text: "Hola",
  createdAt: 20,
  isMine: true,
};

const order = {
  publicId: "payment",
  kind: "request",
  fromViewer: false,
  createdAt: 10,
  isBusinessOrder: false,
  status: "paid",
  amountCents: 1250,
  concept: "Comida",
} as const;

describe("conversationItems", () => {
  it("opens legacy threads with no payment", () => {
    expect(conversationItems({ messages: [], order: null })).toEqual({
      timeline: [],
      newestId: undefined,
    });
    expect(conversationItems({ messages: [message], order: null }).newestId).toBe(
      message.messageId,
    );
  });

  it("interleaves the legacy payment and messages without losing the payment kind", () => {
    expect(conversationItems({ messages: [message], order })).toEqual({
      timeline: [
        { ...order, kind: "transaction", orderKind: "request" },
        { ...message, kind: "message" },
      ],
      newestId: message.messageId,
    });
    expect(conversationItems({ messages: [], order }).newestId).toBe(order.publicId);
  });

  it("keeps all server payments and follows the newest one even without a summary order", () => {
    const payment = {
      ...order,
      kind: "transaction",
      orderKind: order.kind,
      direction: "out",
      isRequest: true,
    } as const;

    const timeline = [
      payment,
      { ...message, kind: "message" as const },
      { ...payment, publicId: "latest", createdAt: 30 },
    ];

    const current = conversationItems({ messages: [message], order: null, timeline });

    expect(current.timeline).toBe(timeline);
    expect(current.newestId).toBe("latest");
  });

  it("uses the server timeline even when empty or when Array.at is unavailable", () => {
    const timeline = [{ ...message, kind: "message" as const }];
    Object.defineProperty(timeline, "at", { value: undefined });
    const current = conversationItems({ messages: [], order, timeline });
    expect(current.timeline).toBe(timeline);
    expect(current.newestId).toBe(message.messageId);
    expect(conversationItems({ messages: [message], order, timeline: [] }).timeline).toEqual([]);
  });
});
