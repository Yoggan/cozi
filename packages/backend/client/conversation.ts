import type { FunctionReturnType } from "convex/server";
import type { api } from "../convex/_generated/api";

type Thread = NonNullable<FunctionReturnType<typeof api.messages.getThread>>;

export type ThreadOrder = Omit<NonNullable<Thread["order"]>, "direction" | "isRequest">;

type Conversation = {
  timeline?: Thread["timeline"];
  messages: Thread["messages"];
  order: ThreadOrder | null;
};

// Older getThread deployments return only messages and a single optional payment.
function legacyTimeline({ messages, order }: Conversation) {
  const items = messages.map((message) => ({ ...message, kind: "message" as const }));

  if (!order) {
    return items;
  }

  const payment = { ...order, kind: "transaction" as const, orderKind: order.kind };

  return [...items, payment].sort((a, b) => a.createdAt - b.createdAt);
}

export function conversationItems(thread: Conversation) {
  const timeline = thread.timeline ?? legacyTimeline(thread);
  const [newest] = timeline.slice(-1);
  const newestId = newest?.kind === "message" ? newest.messageId : newest?.publicId;

  return { timeline, newestId };
}
