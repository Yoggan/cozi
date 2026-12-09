import { expect, test } from "vitest";

import { createTestBackend, createUser } from "../test-utils/harness";
import { api, internal } from "./_generated/api";

test("an old pending report remains unique across fifty newer reports in another chat", async () => {
  const t = createTestBackend();

  const reporter = await createUser(t, {
    subject: "reporter",
    name: "Ana",
    handle: "reporter",
    email: "ana@example.com",
  });

  const owner = await createUser(t, {
    subject: "owner",
    name: "Beto",
    handle: "owner",
    email: "beto@example.com",
  });

  const business = await owner.client.mutation(api.businesses.create, {
    name: "Tienda",
    handle: "tienda",
  });

  const { threadId } = await reporter.client.mutation(api.messages.getOrCreateBusinessThread, {
    businessId: business.businessId,
  });

  await t.run(async (ctx) => {
    const report = { reporterId: reporter.userId, reportedId: owner.userId, evidenceIds: [] };
    await ctx.db.insert("messageReports", { ...report, threadId, status: "pending" });

    const other = await ctx.db.insert("messageThreads", {
      ownerId: owner.userId,
      customerId: reporter.userId,
      channel: "app",
      createdAt: 1,
      updatedAt: 1,
      lastMessageAt: 1,
    });

    for (let index = 0; index < 50; index++) {
      await ctx.db.insert("messageReports", { ...report, threadId: other, status: "reviewed" });
    }
  });

  const status = async () =>
    (await reporter.client.query(api.messages.getThread, { threadId }))?.reportStatus;

  expect(await status()).toBe("syncing");
  await expect(reporter.client.mutation(api.messages.reportThread, { threadId })).rejects.toThrow(
    "actualizando",
  );
  await t.mutation(internal.messageSupport.backfillReportKeys, {});
  expect(await status()).toBe("pending");
  await reporter.client.mutation(api.messages.reportThread, { threadId });
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("messageReports")
        .withIndex("by_threadId_and_reporterId", (q) => q.eq("threadId", threadId))
        .collect(),
    ),
  ).toHaveLength(1);
});
