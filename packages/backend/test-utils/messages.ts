import { vi } from "vitest";

import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { createTestBackend, createUser } from "./harness";

export async function setupGuardrailThreads() {
  const t = createTestBackend();

  const customer = await createUser(t, {
    subject: "auth_guardrails_customer",
    name: "Ana",
    email: "ana@example.com",
    handle: "ana_guardrails",
  });

  const owner = await createUser(t, {
    subject: "auth_guardrails_owner",
    name: "María",
    email: "maria@example.com",
    handle: "maria_guardrails",
  });

  const business = await owner.client.mutation(api.businesses.create, { name: "Fonda María" });

  const reverseBusiness = await customer.client.mutation(api.businesses.create, {
    name: "Fonda Ana",
  });

  const createOrder = async () =>
    await customer.client.mutation(api.p2p.createTransfer, {
      recipientHandle: owner.handle,
      amountCents: 25_000,
    });

  const order = await createOrder();

  const { threadId: orderThread } = await customer.client.mutation(
    api.messages.getOrCreateOrderThread,
    { orderPublicId: order.publicId },
  );

  const { threadId: businessThread } = await customer.client.mutation(
    api.messages.getOrCreateBusinessThread,
    { businessId: business.businessId },
  );

  return {
    t,
    customer,
    owner,
    business,
    reverseBusiness,
    order,
    createOrder,
    orderThread,
    businessThread,
  };
}

export async function insertLegacyThreads(
  setup: Awaited<ReturnType<typeof setupGuardrailThreads>>,
  count: number,
  orderId?: Id<"orders">,
) {
  const { t, owner, customer } = setup;

  return await t.run(async (ctx) => {
    const ids: Array<Id<"messageThreads">> = [];

    for (let index = 1; index <= count; index += 1) {
      const threadId = await ctx.db.insert("messageThreads", {
        orderId,
        ownerId: index % 2 === 0 ? owner.userId : customer.userId,
        customerId: index % 2 === 0 ? customer.userId : owner.userId,
        channel: "app",
        createdAt: index,
        updatedAt: index,
        lastMessageAt: index,
      });

      await ctx.db.insert("messages", {
        threadId,
        senderId: customer.userId,
        text: `Legacy ${index}`,
        createdAt: index,
      });

      ids.push(threadId);
    }

    return ids;
  });
}

export async function drainMerges(t: Awaited<ReturnType<typeof setupGuardrailThreads>>["t"]) {
  // One job merges one thread, so a large pair needs more than the default 100 rounds.
  await t.finishAllScheduledFunctions(vi.runAllTimers, 1000);
}
