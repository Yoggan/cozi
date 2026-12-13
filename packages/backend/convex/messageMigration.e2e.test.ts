import { describe, expect, test, vi } from "vitest";

import { createUser } from "../test-utils/harness";
import { drainMerges, insertLegacyThreads, setupGuardrailThreads } from "../test-utils/messages";
import { api, internal } from "./_generated/api";

/** Deletes the personal thread and returns a business order between the same two people. */
async function replaceWithBusinessOrder({
  t,
  order,
  business,
  orderThread,
}: Awaited<ReturnType<typeof setupGuardrailThreads>>) {
  return await t.run(async (ctx) => {
    const row = await ctx.db
      .query("orders")
      .withIndex("by_public_id", (q) => q.eq("publicId", order.publicId))
      .unique();

    if (!row) {
      throw new Error("Expected an order");
    }

    const { _id, _creationTime, ...fields } = row;
    await ctx.db.delete(orderThread);

    return await ctx.db.insert("orders", {
      ...fields,
      publicId: `${order.publicId}-business`,
      businessId: business.businessId,
    });
  });
}

describe("Large legacy pairs", () => {
  test("stays bounded and consistent before, during, and after the migration", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, orderThread } = setup;
    const ids = await insertLegacyThreads(setup, 200);
    await t.run((ctx) =>
      ctx.db.patch(orderThread, { personalPairKey: undefined, lastMessageAt: 0 }),
    );

    const inbox = await owner.client.query(api.messages.listThreads, { limit: 50 });
    expect(inbox).toHaveLength(2);
    const total = inbox.reduce((sum, thread) => sum + thread.unreadCount, 0);
    expect(total).toBe(31);
    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(total);

    // An old link outside the recent window opens the same conversation as a recent one.
    const linked = await owner.client.query(api.messages.getThread, { threadId: ids[0] });
    const texts = linked?.messages.map((message) => message.text);
    expect(linked?.threadId).toBe(orderThread);
    expect(texts).toHaveLength(31);
    expect(texts).toContain("Legacy 200");
    await expect(
      owner.client.query(api.messages.getThread, { threadId: ids[199] }),
    ).resolves.toEqual(linked);

    await owner.client.mutation(api.messages.reportThread, { threadId: ids[0] });

    const oldReport = await t.run(async (ctx) => {
      const report = await ctx.db.query("messageReports").first();

      if (!report) {
        throw new Error("Expected a report");
      }

      // Reports written before consolidation point at their own legacy thread.
      await ctx.db.patch(report._id, { threadId: ids[0] });

      return report;
    });

    await expect(
      owner.client.query(api.messages.getThread, { threadId: ids[199] }),
    ).resolves.toMatchObject({ reportStatus: "pending" });
    await owner.client.mutation(api.messages.reportThread, { threadId: ids[199] });
    await expect(t.run((ctx) => ctx.db.query("messageReports").collect())).resolves.toHaveLength(1);

    const identity = { subject: "support", tokenIdentifier: "https://auth.example.com|support" };
    await t.run((ctx) =>
      ctx.db.insert("messageSupportReviewers", { tokenIdentifier: identity.tokenIdentifier }),
    );

    const [queued] =
      (await t.withIdentity(identity).query(api.messageSupport.listPendingReports, {})) ?? [];

    expect(queued.evidence).toHaveLength(oldReport.evidenceIds.length);

    vi.useFakeTimers();

    try {
      // Reading a large pair marks every thread read and starts its migration.
      await owner.client.mutation(api.messages.markRead, { threadId: ids[199] });
      await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);
      await Promise.all([
        t.mutation(internal.messageMigration.consolidatePersonalThreads, {}),
        customer.client.mutation(api.messages.sendMessage, { threadId: ids[3], text: "Durante" }),
      ]);
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    const after = await owner.client.query(api.messages.listThreads, { limit: 50 });
    expect(after.reduce((sum, thread) => sum + thread.unreadCount, 0)).toBe(1);
    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);

    const rows = await t.run(async (ctx) => await Promise.all(ids.map((id) => ctx.db.get(id))));
    expect(rows.every((row) => row?.redirectTo === orderThread)).toBe(true);

    const merged = await owner.client.query(api.messages.getThread, { threadId: ids[7] });
    expect(merged?.threadId).toBe(orderThread);
    expect(merged?.messages).toHaveLength(200);
    expect(merged?.messages.at(-1)?.text).toBe("Durante");
    expect(merged?.reportStatus).toBe("pending");
  });

  test("finds personal threads behind many business-order threads", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner } = setup;

    const businessOrderId = await replaceWithBusinessOrder(setup);

    const businessThreads = await insertLegacyThreads(setup, 150, businessOrderId);
    const [first, second] = await insertLegacyThreads(setup, 2);
    await insertLegacyThreads(setup, 150, businessOrderId);

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    const merged = await owner.client.query(api.messages.getThread, { threadId: second });
    expect(merged?.threadId).toBe(first);
    expect(merged?.messages.map((message) => message.text)).toEqual(["Legacy 1", "Legacy 2"]);
    await expect(t.run((ctx) => ctx.db.get(first))).resolves.toMatchObject({
      consolidation: "complete",
    });

    const untouched = await t.run((ctx) => ctx.db.get(businessThreads[0]));
    expect(untouched?.redirectTo).toBeUndefined();
    expect(untouched?.consolidation).toBeUndefined();
  });

  test.each([
    { crowd: 150, case: "within the canonical scan" },
    { crowd: 600, case: "past the canonical scan" },
  ])("shows one conversation from every link behind business orders $case", async ({ crowd }) => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, order } = setup;
    const businessOrderId = await replaceWithBusinessOrder(setup);
    await insertLegacyThreads(setup, crowd, businessOrderId);
    const ids = await insertLegacyThreads(setup, 3);
    await insertLegacyThreads(setup, crowd, businessOrderId);

    const viewFromEachLink = async () => {
      const views = await Promise.all(
        ids.map((threadId) => owner.client.query(api.messages.getThread, { threadId })),
      );

      expect(views[1]).toEqual(views[0]);
      expect(views[2]).toEqual(views[0]);

      return views[0];
    };

    if (crowd === 150) {
      expect((await viewFromEachLink())?.threadId).toBe(ids[0]);
    } else {
      expect(await viewFromEachLink()).toBeNull();
      await owner.client.mutation(api.messages.openLegacyThread, { threadId: ids[1] });
      expect((await viewFromEachLink())?.threadId).toBe(ids[1]);
    }

    // Two links write at once: both land in one thread.
    await Promise.all([
      customer.client.mutation(api.messages.sendMessage, { threadId: ids[2], text: "Uno" }),
      customer.client.mutation(api.messages.sendMessage, { threadId: ids[1], text: "Dos" }),
    ]);
    const sent = await viewFromEachLink();
    expect(sent?.messages.map((message) => message.text)).toEqual(
      expect.arrayContaining(["Uno", "Dos"]),
    );
    await expect(
      owner.client.query(api.messages.getOrderThreadState, { orderPublicId: order.publicId }),
    ).resolves.toMatchObject({ threadId: sent?.threadId });

    await owner.client.mutation(api.messages.setMuted, {
      threadId: ids[0],
      muted: true,
      authUserId: "auth_guardrails_owner",
    });
    await owner.client.mutation(api.messages.markRead, { threadId: ids[1] });
    expect(await viewFromEachLink()).toMatchObject({
      threadId: sent?.threadId,
      isMuted: true,
      unreadCount: 0,
    });

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});
      await t.finishInProgressScheduledFunctions();
      await customer.client.mutation(api.messages.sendMessage, { threadId: ids[0], text: "Tres" });
      await viewFromEachLink();
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    const merged = await viewFromEachLink();
    expect(merged).toMatchObject({ threadId: sent?.threadId, isMuted: true, unreadCount: 1 });
    expect(merged?.messages.map((message) => message.text).sort()).toEqual([
      "Dos",
      "Legacy 1",
      "Legacy 2",
      "Legacy 3",
      "Tres",
      "Uno",
    ]);
  });

  test("a new chat behind unscanned business orders merges the older personal thread", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, order } = setup;
    const businessOrderId = await replaceWithBusinessOrder(setup);
    await insertLegacyThreads(setup, 600, businessOrderId);
    const [legacy] = await insertLegacyThreads(setup, 1);

    vi.useFakeTimers();

    try {
      const { threadId } = await owner.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: order.publicId,
      });

      await drainMerges(t);
      await expect(
        owner.client.query(api.messages.getThread, { threadId: legacy }),
      ).resolves.toMatchObject({ threadId, messages: [{ text: "Legacy 1" }] });
    } finally {
      vi.useRealTimers();
    }
  });

  test("merges legacy threads into a thread that already holds the pair key", async () => {
    const setup = await setupGuardrailThreads();
    const { t, orderThread } = setup;
    const ids = await insertLegacyThreads(setup, 3);

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    const rows = await t.run(async (ctx) => await Promise.all(ids.map((id) => ctx.db.get(id))));
    expect(rows.map((row) => row?.redirectTo)).toEqual(ids.map(() => orderThread));
  });
});

async function setupOversizedPair() {
  const setup = await setupGuardrailThreads();
  const { t, customer, orderThread } = setup;

  await t.run(async (ctx) => {
    await ctx.db.patch(orderThread, { personalPairKey: undefined, consolidation: undefined });

    for (let index = 0; index < 5001; index += 1) {
      await ctx.db.insert("messages", {
        threadId: orderThread,
        senderId: customer.userId,
        text: "Pendiente",
        // Ties across batch boundaries.
        createdAt: Math.floor(index / 1000),
      });
    }
  });

  const [legacyId] = await insertLegacyThreads(setup, 1);

  return { ...setup, legacyId };
}

async function startCounting({ t, orderThread }: Awaited<ReturnType<typeof setupOversizedPair>>) {
  await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});

  for (let round = 0; round < 10; round += 1) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    const thread = await t.run((ctx) => ctx.db.get(orderThread));

    if (thread?.ownerUnreadScan) {
      return;
    }
  }

  throw new Error("Expected a resumable count");
}

describe("Oversized unread counts", () => {
  test("finishes with the recipient offline and keeps messages sent meanwhile", async () => {
    const setup = await setupOversizedPair();
    const { t, owner, customer, orderThread, legacyId } = setup;
    vi.useFakeTimers();

    try {
      await startCounting(setup);
      await customer.client.mutation(api.messages.sendMessage, {
        threadId: legacyId,
        text: "Durante",
      });
      await drainMerges(t);

      const progress = await t.query(
        internal.messageMigration.personalThreadConsolidationProgress,
        {},
      );

      expect(progress.counts).toMatchObject({ running: 0, deferred: 0, failed: 0, complete: 1 });
    } finally {
      vi.useRealTimers();
    }

    const thread = await t.run((ctx) => ctx.db.get(orderThread));
    expect(thread).toMatchObject({ ownerUnread: 5003, customerUnread: 0 });
    expect(thread?.ownerUnreadScan).toBeUndefined();
    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(5003);
    await expect(t.run((ctx) => ctx.db.get(legacyId))).resolves.toMatchObject({
      redirectTo: orderThread,
    });
  });

  test("merges with both participants offline", async () => {
    const { t, orderThread } = await setupOversizedPair();
    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      consolidation: "complete",
      ownerUnread: 5002,
      customerUnread: 0,
    });
  });

  test("a read during the count wins over it", async () => {
    const setup = await setupOversizedPair();
    const { t, owner, customer, legacyId } = setup;
    vi.useFakeTimers();

    try {
      await startCounting(setup);
      await owner.client.mutation(api.messages.markRead, { threadId: legacyId });
      await customer.client.mutation(api.messages.sendMessage, {
        threadId: legacyId,
        text: "Después",
      });
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);
  });

  test("a backfill that overlaps the merge does not count moved messages twice", async () => {
    const setup = await setupGuardrailThreads();
    const { t, customer, owner, orderThread } = setup;
    const [source] = await insertLegacyThreads(setup, 1);

    await t.run(async (ctx) => {
      await ctx.db.patch(orderThread, { consolidation: "running" });
      // 700 unread messages after 700 read ones.
      await ctx.db.patch(source, { customerLastReadAt: 700 });

      for (let index = 2; index <= 1400; index += 1) {
        await ctx.db.insert("messages", {
          threadId: source,
          senderId: customer.userId,
          text: "Legacy",
          createdAt: index,
        });
      }
    });

    vi.useFakeTimers();

    try {
      const step = { threadId: orderThread };
      const count = internal.messageMigration.backfillThreadUnreadCounters;
      const merge = internal.messageMigration.advancePersonalThreadMerge;
      // One side is empty; the other stops mid-scan.
      await t.mutation(count, { threadId: source });
      await t.mutation(count, { threadId: source });
      await expect(t.run((ctx) => ctx.db.get(source))).resolves.toHaveProperty(
        "customerUnreadScan.count",
        500,
      );
      // Settles both canonical counters, then moves a first batch.
      await t.mutation(merge, step);
      await t.mutation(merge, step);
      await t.mutation(merge, step);
      await t.run((ctx) => ctx.db.patch(orderThread, { consolidation: undefined }));
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {});
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(700);
  });
});

describe("Unread counter backfill", () => {
  test("backfills counters for threads written before they existed", async () => {
    const { t, customer, owner, orderThread, businessThread } = await setupGuardrailThreads();

    for (const text of ["Uno", "Dos", "Tres"]) {
      await customer.client.mutation(api.messages.sendMessage, { threadId: orderThread, text });
    }

    await owner.client.mutation(api.messages.sendMessage, {
      threadId: businessThread,
      text: "Hola",
    });

    const stripCounters = (threadId: typeof orderThread) =>
      t.run((ctx) => ctx.db.patch(threadId, { ownerUnread: undefined, customerUnread: undefined }));

    await stripCounters(orderThread);
    await stripCounters(businessThread);

    // Un envío sobre un hilo sin contadores parte de los no leídos reales.
    await customer.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Cuatro",
    });

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      ownerUnread: 4,
      customerUnread: 0,
    });

    await stripCounters(orderThread);

    await t.run(async (ctx) => {
      // This pair predates the migration.
      await ctx.db.patch(orderThread, { consolidation: undefined });

      for (let index = 0; index < 30; index += 1) {
        const threadId = await ctx.db.insert("messageThreads", {
          customerId: customer.userId,
          ownerId: owner.userId,
          channel: "app",
          lastMessageAt: index,
          createdAt: index,
          updatedAt: index,
        });

        await ctx.db.insert("messages", {
          threadId,
          senderId: customer.userId,
          text: "Mensaje viejo",
          createdAt: index,
        });
      }
    });

    const inbox = await owner.client.query(api.messages.listThreads, { limit: 50 });
    expect(inbox.reduce((sum, thread) => sum + thread.unreadCount, 0)).toBe(34);
    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(34);

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.backfillUnreadCounters, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(34);
    await expect(customer.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);
    await expect(t.run((ctx) => ctx.db.get(businessThread))).resolves.toMatchObject({
      ownerUnread: 0,
      customerUnread: 1,
    });
  });

  test("backfills exact counts above the old 100 message scan cap", async () => {
    const { t, customer, orderThread } = await setupGuardrailThreads();

    await t.run(async (ctx) => {
      for (let index = 0; index < 150; index += 1) {
        await ctx.db.insert("messages", {
          threadId: orderThread,
          senderId: customer.userId,
          text: `Mensaje ${index}`,
          createdAt: index,
        });
      }
    });

    await t.run((ctx) =>
      ctx.db.patch(orderThread, { ownerUnread: undefined, customerUnread: undefined }),
    );

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.backfillUnreadCounters, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      ownerUnread: 150,
      customerUnread: 0,
    });
  });

  test("counts a long thread without spending the budget on read history", async () => {
    const { t, customer, orderThread } = await setupGuardrailThreads();

    await t.run(async (ctx) => {
      for (let index = 0; index < 5200; index += 1) {
        await ctx.db.insert("messages", {
          threadId: orderThread,
          senderId: customer.userId,
          text: `Historial ${index}`,
          createdAt: index,
        });
      }

      await ctx.db.patch(orderThread, {
        ownerLastReadAt: 5197,
        customerUnread: undefined,
      });
    });

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.backfillUnreadCounters, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      ownerUnread: 2,
    });
  });
});

describe("Continuous conversations", () => {
  test("combines profile and order history, preserves links, mutes, counters and reports", async () => {
    const { t, owner, customer, business, businessThread, orderThread, order } =
      await setupGuardrailThreads();

    const { first, second } = await t.run(async (ctx) => {
      const template = await ctx.db
        .query("orders")
        .withIndex("by_public_id", (q) => q.eq("publicId", order.publicId))
        .unique();

      if (!template) {
        throw new Error("Missing personal order");
      }

      const { _id, _creationTime, ...fields } = template;
      await ctx.db.patch(businessThread, {
        consolidation: undefined,
        ownerMuted: false,
        lastMessageAt: 0,
      });

      const addOrder = async (createdAt: number) => {
        const orderId = await ctx.db.insert("orders", {
          ...fields,
          businessId: business.businessId,
          publicId: "shop-" + createdAt,
          createdAt,
        });

        const threadId = await ctx.db.insert("messageThreads", {
          orderId,
          ownerId: owner.userId,
          customerId: customer.userId,
          channel: "app",
          createdAt,
          updatedAt: createdAt,
          lastMessageAt: createdAt + 1,
          ownerMuted: createdAt === 10,
          customerMuted: true,
        });

        const messageId = await ctx.db.insert("messages", {
          threadId,
          senderId: customer.userId,
          text: "Order " + createdAt,
          createdAt: createdAt + 1,
        });

        return { threadId, messageId };
      };

      const first = await addOrder(10);
      const second = await addOrder(20);
      await ctx.db.insert("messageReports", {
        conversationKey: first.threadId,
        threadId: first.threadId,
        reporterId: owner.userId,
        reportedId: customer.userId,
        status: "pending",
        evidenceIds: [first.messageId],
        sourceMessageId: first.messageId,
      });

      return { first, second };
    });

    const view = (threadId: typeof businessThread) =>
      owner.client.query(api.messages.getThread, { threadId });

    const before = await view(first.threadId);
    expect(before).toMatchObject({
      threadId: businessThread,
      isMuted: true,
      unreadCount: 2,
      reportStatus: "pending",
      business: { businessId: business.businessId },
    });
    expect(before?.timeline.map((row) => row.createdAt)).toEqual([10, 11, 20, 21]);
    expect((await view(orderThread))?.timeline).toHaveLength(1);
    expect(await owner.client.query(api.messages.listThreads, {})).toHaveLength(2);

    for (const orderPublicId of ["shop-10", "shop-20"]) {
      expect(
        await customer.client.mutation(api.messages.getOrCreateOrderThread, { orderPublicId }),
      ).toEqual({ threadId: businessThread });
      expect(await owner.client.query(api.messages.getOrderThreadState, { orderPublicId })).toEqual(
        { threadId: businessThread, canMessage: true },
      );
    }

    await owner.client.mutation(api.messages.reportThread, { threadId: second.threadId });
    await customer.client.mutation(api.messages.setMuted, {
      threadId: first.threadId,
      authUserId: "auth_guardrails_customer",
      muted: false,
    });
    await owner.client.mutation(api.mobileNotifications.setPreferences, {
      authUserId: "auth_guardrails_owner",
      kind: "businessMessages",
      enabled: true,
    });
    await customer.client.mutation(api.messages.sendMessage, {
      threadId: second.threadId,
      text: "Muted",
    });
    expect(await t.run((ctx) => ctx.db.query("mobileNotificationEvents").first())).toBeNull();

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageSupport.backfillReportKeys, {});

      for (let i = 0; i < 2; i++) {
        await t.mutation(internal.messageMigration.consolidatePersonalThreads, {
          includeBusiness: true,
        });
        await drainMerges(t);
      }
    } finally {
      vi.useRealTimers();
    }

    const merged = await view(businessThread);
    expect(merged).toMatchObject({ isMuted: true, unreadCount: 3, reportStatus: "pending" });
    expect(merged?.timeline).toHaveLength(5);
    expect(await view(first.threadId)).toEqual(merged);
    expect(await view(second.threadId)).toEqual(merged);
    expect(
      await customer.client.query(api.messages.getThread, { threadId: second.threadId }),
    ).toMatchObject({ isMuted: false });
    expect(await t.run((ctx) => ctx.db.query("messageReports").take(2))).toMatchObject([
      { threadId: businessThread, evidenceIds: [first.messageId] },
    ]);
    await owner.client.mutation(api.messages.markRead, { threadId: first.threadId });
    expect(await owner.client.query(api.messages.unreadTotal, {})).toBe(0);
  });

  test("a mute outside the visible history suppresses delivery until an explicit unmute", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, businessThread } = setup;
    const orderId = await replaceWithBusinessOrder(setup);

    await t.run(async (ctx) => {
      await ctx.db.patch(businessThread, { consolidation: undefined });

      for (let index = 1; index <= 33; index++) {
        await ctx.db.insert("messageThreads", {
          orderId,
          ownerId: owner.userId,
          customerId: customer.userId,
          channel: "app",
          createdAt: index,
          updatedAt: index,
          lastMessageAt: index,
          ownerMuted: index === 1,
        });
      }
    });

    const authUserId = "auth_guardrails_owner";
    const message = { threadId: businessThread, text: "Hello" };
    const event = () => t.run((ctx) => ctx.db.query("mobileNotificationEvents").first());

    vi.useFakeTimers();

    try {
      await owner.client.mutation(api.mobileNotifications.setPreferences, {
        authUserId,
        kind: "businessMessages",
        enabled: true,
      });
      await customer.client.mutation(api.messages.sendMessage, message);
      expect(await event()).toBeNull();
      await owner.client.mutation(api.messages.setMuted, {
        authUserId,
        threadId: businessThread,
        muted: false,
      });
      await customer.client.mutation(api.messages.sendMessage, message);
      expect(await event()).toMatchObject({ recipientId: owner.userId });
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a new order opens the same chat as the profile for that customer only", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, business, businessThread, order } = setup;
    await replaceWithBusinessOrder(setup);
    await t.run((ctx) => ctx.db.delete(businessThread));

    const other = await createUser(t, {
      subject: "another_customer",
      name: "Other",
      email: "other@example.com",
      handle: "another_customer",
    });

    const orderPublicId = order.publicId + "-business";

    const { threadId } = await owner.client.mutation(api.messages.getOrCreateOrderThread, {
      orderPublicId,
    });

    const args = { businessId: business.businessId };
    expect(await customer.client.mutation(api.messages.getOrCreateBusinessThread, args)).toEqual({
      threadId,
    });

    const separate = await other.client.mutation(api.messages.getOrCreateBusinessThread, args);
    expect(separate.threadId).not.toBe(threadId);
    expect(await other.client.query(api.messages.getThread, { threadId })).toBeNull();
    expect(await other.client.query(api.messages.getThread, separate)).toMatchObject({
      timeline: [],
    });
    expect(await other.client.query(api.messages.getOrderThreadState, { orderPublicId })).toEqual({
      canMessage: false,
      threadId: null,
    });
    expect(await owner.client.query(api.messages.listThreads, {})).toHaveLength(2);
  });

  test("claims an order-only business history when opening the profile", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, business, businessThread, order } = setup;
    const orderId = await replaceWithBusinessOrder(setup);
    await t.run((ctx) => ctx.db.delete(businessThread));

    const alias = await t.run((ctx) =>
      ctx.db.insert("messageThreads", {
        orderId,
        ownerId: owner.userId,
        customerId: customer.userId,
        channel: "app",
        lastMessageAt: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );

    expect(
      await customer.client.mutation(api.messages.getOrCreateBusinessThread, {
        businessId: business.businessId,
      }),
    ).toEqual({ threadId: alias });
    expect(
      await owner.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: order.publicId + "-business",
      }),
    ).toEqual({ threadId: alias });
    expect(await t.run((ctx) => ctx.db.get(alias))).toMatchObject({
      businessId: business.businessId,
    });
  });

  test("maps legacy personal mutes to the participant across reversed roles", async () => {
    const setup = await setupGuardrailThreads();
    const { t, owner, customer, orderThread } = setup;
    const [reverse] = await insertLegacyThreads(setup, 1);
    await t.run(async (ctx) => {
      await ctx.db.patch(orderThread, { ownerMuted: false, consolidation: undefined });
      await ctx.db.patch(reverse, { customerMuted: true });
    });
    vi.useFakeTimers();

    try {
      await t.mutation(internal.messageMigration.consolidatePersonalThreads, {
        includeBusiness: true,
      });
      await drainMerges(t);
    } finally {
      vi.useRealTimers();
    }

    expect(await owner.client.query(api.messages.getThread, { threadId: reverse })).toMatchObject({
      threadId: orderThread,
      isMuted: true,
      unreadCount: 1,
    });
    expect(
      await customer.client.query(api.messages.getThread, { threadId: orderThread }),
    ).toMatchObject({ isMuted: false });
  });
});
