import { describe, expect, test, vi } from "vitest";

import { createTestBackend, createUser, setupMealBusiness } from "../test-utils/harness";
import { api, internal } from "./_generated/api";

describe("E2E: in-app messaging attached to orders and businesses", () => {
  test("reuses the order thread, blocks outsiders, and tracks unread counts", async () => {
    const t = createTestBackend();

    const sender = await createUser(t, {
      subject: "auth_chat_sender",
      name: "Sofía Morales",
      email: "sofia@gmail.com",
      handle: "sofia_m",
    });

    const receiver = await createUser(t, {
      subject: "auth_chat_receiver",
      name: "Jorge Castro",
      email: "jorge@gmail.com",
      handle: "jorge_c",
    });

    const outsider = await createUser(t, {
      subject: "auth_chat_outsider",
      name: "Diego Pérez",
      email: "diego@gmail.com",
      handle: "diego_p",
    });

    const transfer = await sender.client.mutation(api.p2p.createTransfer, {
      recipientHandle: "jorge_c",
      amountCents: 25_000,
      note: "Boleto de cine",
    });

    const initialState = await sender.client.query(api.messages.getOrderThreadState, {
      orderPublicId: transfer.publicId,
    });

    expect(initialState).toEqual({ canMessage: true, threadId: null });

    // Cualquiera de los dos abre el hilo y el otro lo reutiliza.
    const opened = await sender.client.mutation(api.messages.getOrCreateOrderThread, {
      orderPublicId: transfer.publicId,
    });

    const reused = await receiver.client.mutation(api.messages.getOrCreateOrderThread, {
      orderPublicId: transfer.publicId,
    });

    expect(reused.threadId).toBe(opened.threadId);

    // Solo los participantes pueden leer o escribir.
    await expect(
      outsider.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: transfer.publicId,
      }),
    ).rejects.toThrow("No tienes acceso a esta conversación");
    await expect(
      outsider.client.query(api.messages.getThread, { threadId: opened.threadId }),
    ).resolves.toBeNull();
    await expect(
      outsider.client.mutation(api.messages.sendMessage, {
        threadId: opened.threadId,
        text: "Hola",
      }),
    ).rejects.toThrow("Conversación no encontrada");
    await expect(
      outsider.client.mutation(api.messages.markRead, { threadId: opened.threadId }),
    ).rejects.toThrow("Conversación no encontrada");

    const sent = await sender.client.mutation(api.messages.sendMessage, {
      threadId: opened.threadId,
      text: "  ¿Te va bien a las 7?  ",
    });

    expect(sent.messageId).toBeTruthy();

    const senderThreads = await sender.client.query(api.messages.listThreads, {});
    expect(senderThreads).toHaveLength(1);
    expect(senderThreads[0]).toMatchObject({
      threadId: opened.threadId,
      viewerRole: "customer",
      counterpartName: "Jorge Castro",
      counterpartHandle: "jorge_c",
      unreadCount: 0,
    });
    expect(senderThreads[0].lastMessage?.text).toBe("¿Te va bien a las 7?");
    expect(senderThreads[0].order?.publicId).toBe(transfer.publicId);
    expect(senderThreads[0].order?.amountCents).toBe(25_000);
    expect(senderThreads[0].order?.concept).toBe("Boleto de cine");

    const receiverThreads = await receiver.client.query(api.messages.listThreads, {});
    expect(receiverThreads[0].viewerRole).toBe("owner");
    expect(receiverThreads[0].counterpartName).toBe("Sofía Morales");
    expect(receiverThreads[0].unreadCount).toBe(1);
    await expect(receiver.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);
    await expect(sender.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);

    const conversation = await receiver.client.query(api.messages.getThread, {
      threadId: opened.threadId,
    });

    expect(conversation?.messages.map((message) => message.text)).toEqual(["¿Te va bien a las 7?"]);
    expect(conversation?.messages[0]?.isMine).toBe(false);
    expect(conversation?.unreadCount).toBe(1);

    await receiver.client.mutation(api.messages.markRead, { threadId: opened.threadId });
    expect((await receiver.client.query(api.messages.listThreads, {}))[0]?.unreadCount).toBe(0);
    await expect(receiver.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);

    const stateAfter = await sender.client.query(api.messages.getOrderThreadState, {
      orderPublicId: transfer.publicId,
    });

    expect(stateAfter.threadId).toBe(opened.threadId);

    // Validación de texto: no vacío y máximo 1000 caracteres.
    await expect(
      sender.client.mutation(api.messages.sendMessage, {
        threadId: opened.threadId,
        text: "   ",
      }),
    ).rejects.toThrow("Escribe un mensaje");
    await expect(
      sender.client.mutation(api.messages.sendMessage, {
        threadId: opened.threadId,
        text: "x".repeat(1001),
      }),
    ).rejects.toThrow("1000 caracteres");
  });

  test("shares a timeline across payment directions and legacy thread links", async () => {
    const t = createTestBackend();

    const alice = await createUser(t, {
      subject: "pair_alice",
      name: "Alice",
      email: "alice@example.com",
      handle: "pair_alice",
    });

    const bob = await createUser(t, {
      subject: "pair_bob",
      name: "Bob",
      email: "bob@example.com",
      handle: "pair_bob",
    });

    const outbound = await alice.client.mutation(api.p2p.createTransfer, {
      recipientHandle: "pair_bob",
      amountCents: 2000,
    });

    const inbound = await bob.client.mutation(api.p2p.createTransfer, {
      recipientHandle: "pair_alice",
      amountCents: 3000,
    });

    const [first, second] = await Promise.all([
      alice.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: outbound.publicId,
      }),
      bob.client.mutation(api.messages.getOrCreateOrderThread, { orderPublicId: inbound.publicId }),
    ]);

    expect(first.threadId).toBe(second.threadId);

    const legacyMessageCount = 65;

    const legacyId = await t.run(async (ctx) => {
      await ctx.db.patch(first.threadId, { personalPairKey: undefined });

      const now = Date.now();

      const order = await ctx.db
        .query("orders")
        .withIndex("by_public_id", (q) => q.eq("publicId", inbound.publicId))
        .unique();

      const threadId = await ctx.db.insert("messageThreads", {
        orderId: order?._id,
        ownerId: alice.userId,
        customerId: bob.userId,
        channel: "app",
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
        ownerUnread: legacyMessageCount,
        customerUnread: 0,
      });

      for (let index = 0; index < legacyMessageCount; index += 1) {
        await ctx.db.insert("messages", {
          threadId,
          senderId: bob.userId,
          text: "Legacy",
          createdAt: now - legacyMessageCount + index,
        });
      }

      return threadId;
    });

    const inbox = await alice.client.query(api.messages.listThreads, {});
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ threadId: first.threadId, unreadCount: legacyMessageCount });
    const conversation = await alice.client.query(api.messages.getThread, { threadId: legacyId });
    expect(conversation?.threadId).toBe(first.threadId);
    expect(conversation?.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "transaction",
          publicId: outbound.publicId,
          direction: "out",
        }),
        expect.objectContaining({
          kind: "transaction",
          publicId: inbound.publicId,
          direction: "in",
        }),
        expect.objectContaining({ kind: "message", text: "Legacy" }),
      ]),
    );
    await alice.client.mutation(api.messages.reportThread, { threadId: legacyId });
    vi.useFakeTimers();

    try {
      await t.mutation(internal.messages.consolidatePersonalThreads, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      await t.mutation(internal.messages.mergePersonalThread, { threadId: legacyId });
    } finally {
      vi.useRealTimers();
    }

    const merged = await alice.client.query(api.messages.getThread, { threadId: legacyId });
    expect(merged?.messages).toEqual(conversation?.messages);
    expect(merged).toMatchObject({
      threadId: first.threadId,
      unreadCount: legacyMessageCount,
      reportStatus: "pending",
    });
    await expect(alice.client.query(api.messages.unreadTotal, {})).resolves.toBe(
      legacyMessageCount,
    );

    const oldThread = await t.run((ctx) => ctx.db.get(legacyId));
    expect(oldThread?.redirectTo).toBe(first.threadId);
    await alice.client.mutation(api.messages.markRead, { threadId: first.threadId });
    await expect(alice.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);
    await alice.client.mutation(api.messages.sendMessage, { threadId: legacyId, text: "Reply" });
    const reply = await bob.client.query(api.messages.getThread, { threadId: first.threadId });
    expect(reply?.messages).toHaveLength(legacyMessageCount + 1);
    expect(reply?.messages.at(-1)?.text).toBe("Reply");
  });

  test("a request whose payer has no Cozi account cannot open a thread", async () => {
    const t = createTestBackend();

    const requester = await createUser(t, {
      subject: "auth_chat_requester",
      name: "Lucía Vega",
      email: "lucia@gmail.com",
      handle: "lucia_v",
    });

    const request = await requester.client.mutation(api.p2p.createRequest, {
      amountCents: 15_000,
      note: "Uber al aeropuerto",
    });

    await expect(
      requester.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: request.publicId,
      }),
    ).rejects.toThrow("El comprador aún no tiene cuenta en Cozi");

    await expect(
      requester.client.query(api.messages.getOrderThreadState, {
        orderPublicId: request.publicId,
      }),
    ).resolves.toEqual({ canMessage: false, threadId: null });
  });

  test("a customer opens a business thread and the owner replies from the inbox", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_chat_business_owner",
      name: "María Torres",
      email: "maria@fondamaria.mx",
      handle: "maria_fonda",
    });

    const customer = await createUser(t, {
      subject: "auth_chat_business_customer",
      name: "Ana López",
      email: "ana@gmail.com",
      handle: "ana_lopez",
    });

    const fonda = await setupMealBusiness(owner.client, {
      name: "Fonda María",
      handle: "fonda_maria",
      acceptingOrders: true,
      tipsEnabled: false,
    });

    await expect(
      owner.client.mutation(api.messages.getOrCreateBusinessThread, {
        businessId: fonda.businessId,
      }),
    ).rejects.toThrow("No puedes iniciar una conversación con tu propio negocio");

    const opened = await customer.client.mutation(api.messages.getOrCreateBusinessThread, {
      businessId: fonda.businessId,
    });

    const reused = await customer.client.mutation(api.messages.getOrCreateBusinessThread, {
      businessId: fonda.businessId,
    });

    expect(reused.threadId).toBe(opened.threadId);

    await customer.client.mutation(api.messages.sendMessage, {
      threadId: opened.threadId,
      text: "¿Tienen mesa para 4 hoy?",
    });

    const ownerThreads = await owner.client.query(api.messages.listThreads, {});
    expect(ownerThreads).toHaveLength(1);
    expect(ownerThreads[0]).toMatchObject({
      threadId: opened.threadId,
      viewerRole: "owner",
      counterpartName: "Ana López",
      counterpartHandle: "ana_lopez",
      unreadCount: 1,
    });
    expect(ownerThreads[0].business?.name).toBe("Fonda María");
    expect(ownerThreads[0].business?.handle).toBe("fonda_maria");

    const customerThreads = await customer.client.query(api.messages.listThreads, {});
    expect(customerThreads[0].viewerRole).toBe("customer");
    expect(customerThreads[0].counterpartName).toBe("Fonda María");
    expect(customerThreads[0].counterpartHandle).toBe("fonda_maria");
    expect(customerThreads[0].unreadCount).toBe(0);

    await owner.client.mutation(api.messages.sendMessage, {
      threadId: opened.threadId,
      text: "Sí, a las 2 pm.",
    });

    const customerInbox = await customer.client.query(api.messages.listThreads, {});
    expect(customerInbox[0].unreadCount).toBe(1);
    await expect(customer.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);
    expect(customerInbox[0].lastMessage?.text).toBe("Sí, a las 2 pm.");
  });
});

async function setupGuardrailThreads() {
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

describe("Messaging guardrails", () => {
  test("shares the sender limit across order and business threads and refills it", async () => {
    const { customer, owner, orderThread, businessThread } = await setupGuardrailThreads();
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      const attempts = await Promise.allSettled(
        Array.from({ length: 12 }, (_, index) =>
          customer.client.mutation(api.messages.sendMessage, {
            threadId: index % 2 === 0 ? orderThread : businessThread,
            text: `Mensaje ${index}`,
          }),
        ),
      );

      expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(10);
      const failures = attempts.filter((attempt) => attempt.status === "rejected");
      expect(failures).toHaveLength(2);

      for (const failure of failures) {
        expect(failure.reason).toHaveProperty(
          "message",
          expect.stringContaining("demasiados mensajes"),
        );
      }

      const order = await owner.client.query(api.messages.getThread, { threadId: orderThread });

      const business = await owner.client.query(api.messages.getThread, {
        threadId: businessThread,
      });

      expect((order?.messages.length ?? 0) + (business?.messages.length ?? 0)).toBe(10);

      await owner.client.mutation(api.messages.sendMessage, {
        threadId: businessThread,
        text: "Respuesta",
      });
      vi.setSystemTime(Date.now() + 4000);
      await customer.client.mutation(api.messages.sendMessage, {
        threadId: orderThread,
        text: "Otro mensaje",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("blocks both directions across thread entry points while preserving existing history", async () => {
    const {
      t,
      customer,
      owner,
      order,
      createOrder,
      business,
      reverseBusiness,
      orderThread,
      businessThread,
    } = await setupGuardrailThreads();

    const blockedError = "No se pueden enviar mensajes";
    await customer.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Historial de orden",
    });
    await owner.client.mutation(api.messages.sendMessage, {
      threadId: businessThread,
      text: "Historial de negocio",
    });
    await owner.client.mutation(api.messages.setCounterpartBlocked, {
      threadId: businessThread,
      blocked: true,
    });
    await owner.client.mutation(api.messages.setCounterpartBlocked, {
      threadId: orderThread,
      blocked: true,
    });
    expect(await t.run((ctx) => ctx.db.query("messageBlocks").take(2))).toHaveLength(1);

    for (const threadId of [orderThread, businessThread]) {
      for (const { client } of [customer, owner]) {
        await expect(
          client.mutation(api.messages.sendMessage, { threadId, text: "Bloqueado" }),
        ).rejects.toThrow(blockedError);
        const thread = await client.query(api.messages.getThread, { threadId });
        expect(thread?.canSend).toBe(false);
        expect(thread?.messages).toHaveLength(1);
        await client.mutation(api.messages.markRead, { threadId });
      }
    }

    await expect(customer.client.query(api.messages.listThreads, {})).resolves.toHaveLength(2);
    await expect(
      customer.client.query(api.messages.getOrderThreadState, { orderPublicId: order.publicId }),
    ).resolves.toEqual({ canMessage: true, threadId: orderThread });
    await expect(
      owner.client.mutation(api.messages.getOrCreateOrderThread, { orderPublicId: order.publicId }),
    ).resolves.toEqual({ threadId: orderThread });
    await expect(
      customer.client.mutation(api.messages.getOrCreateBusinessThread, {
        businessId: business.businessId,
      }),
    ).resolves.toEqual({ threadId: businessThread });

    const anotherOrder = await createOrder();
    await expect(
      customer.client.query(api.messages.getOrderThreadState, {
        orderPublicId: anotherOrder.publicId,
      }),
    ).resolves.toEqual({ canMessage: true, threadId: orderThread });
    await expect(
      customer.client.mutation(api.messages.getOrCreateOrderThread, {
        orderPublicId: anotherOrder.publicId,
      }),
    ).resolves.toEqual({ threadId: orderThread });
    await expect(
      owner.client.mutation(api.messages.getOrCreateBusinessThread, {
        businessId: reverseBusiness.businessId,
      }),
    ).rejects.toThrow(blockedError);

    await customer.client.mutation(api.messages.setCounterpartBlocked, {
      threadId: orderThread,
      blocked: false,
    });
    await expect(
      customer.client.mutation(api.messages.sendMessage, {
        threadId: orderThread,
        text: "Bloqueado",
      }),
    ).rejects.toThrow(blockedError);
    await owner.client.mutation(api.messages.setCounterpartBlocked, {
      threadId: orderThread,
      blocked: false,
    });
    await customer.client.mutation(api.messages.sendMessage, {
      threadId: businessThread,
      text: "Disponible",
    });
    await owner.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Disponible",
    });
  });

  test("deduplicates reports, allows new incidents after review, and protects evidence", async () => {
    const { t, customer, owner, orderThread } = await setupGuardrailThreads();

    const outsider = await createUser(t, {
      subject: "auth_guardrails_outsider",
      name: "Diego",
      email: "diego@example.com",
      handle: "diego_guardrails",
    });

    const supportSubject = "auth_guardrails_support";
    await createUser(t, {
      subject: supportSubject,
      name: "Soporte",
      email: "soporte@example.com",
      handle: "soporte_guardrails",
    });
    const tokenIdentifier = `https://auth.example.com|${supportSubject}`;
    const support = t.withIdentity({ subject: supportSubject, tokenIdentifier });

    const reviewerId = await t.run((ctx) =>
      ctx.db.insert("messageSupportReviewers", { tokenIdentifier }),
    );

    await expect(
      outsider.client.mutation(api.messages.setCounterpartBlocked, {
        threadId: orderThread,
        blocked: true,
      }),
    ).rejects.toThrow("Conversación no encontrada");
    await expect(
      outsider.client.mutation(api.messages.reportThread, { threadId: orderThread }),
    ).rejects.toThrow("Conversación no encontrada");
    await owner.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Mensaje reportado",
    });

    const reportArgs = { threadId: orderThread };
    await Promise.all([
      customer.client.mutation(api.messages.reportThread, reportArgs),
      customer.client.mutation(api.messages.reportThread, reportArgs),
    ]);
    await customer.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Mensaje posterior",
    });

    const reports = await support.query(api.messageSupport.listPendingReports, {});
    expect(reports).toHaveLength(1);
    const report = reports?.[0];

    if (!report) {
      throw new Error("Expected a pending report");
    }

    expect(report.reporterId).toBe(customer.userId);
    expect(report.reportedId).toBe(owner.userId);
    expect(report.evidence.map(({ text }) => text)).toEqual(["Mensaje reportado"]);
    await expect(support.query(api.messages.getThread, reportArgs)).resolves.toBeNull();
    await expect(support.query(api.messages.listThreads, {})).resolves.toEqual([]);
    await expect(customer.client.query(api.messages.getThread, reportArgs)).resolves.toMatchObject({
      reportStatus: "pending",
    });
    await expect(owner.client.query(api.messages.getThread, reportArgs)).resolves.toMatchObject({
      reportStatus: "available",
    });

    const reviewArgs = { reportId: report.reportId };

    for (const client of [t, customer.client, outsider.client]) {
      await expect(client.query(api.messageSupport.listPendingReports, {})).resolves.toBeNull();
      await expect(
        client.mutation(api.messageSupport.markReportReviewed, reviewArgs),
      ).rejects.toThrow("No tienes acceso a los reportes");
    }

    await support.mutation(api.messageSupport.markReportReviewed, reviewArgs);
    const reviewed = await t.run((ctx) => ctx.db.get(report.reportId));
    expect(reviewed).toMatchObject({
      status: "reviewed",
      reviewedBy: tokenIdentifier,
      reviewedAt: expect.any(Number),
    });
    await support.mutation(api.messageSupport.markReportReviewed, reviewArgs);
    await customer.client.mutation(api.messages.reportThread, reportArgs);
    await expect(t.run((ctx) => ctx.db.get(report.reportId))).resolves.toEqual(reviewed);
    await expect(support.query(api.messageSupport.listPendingReports, {})).resolves.toEqual([]);
    await expect(customer.client.query(api.messages.getThread, reportArgs)).resolves.toMatchObject({
      reportStatus: "reviewed",
    });

    const freshMessage = await owner.client.mutation(api.messages.sendMessage, {
      threadId: orderThread,
      text: "Nuevo incidente",
    });

    await expect(customer.client.query(api.messages.getThread, reportArgs)).resolves.toMatchObject({
      reportStatus: "available",
    });
    await Promise.all([
      customer.client.mutation(api.messages.reportThread, reportArgs),
      customer.client.mutation(api.messages.reportThread, reportArgs),
    ]);

    const followUps = await support.query(api.messageSupport.listPendingReports, {});
    expect(followUps).toHaveLength(1);
    expect(followUps?.[0]?.reportId).not.toBe(report.reportId);
    expect(followUps?.[0]?.evidence).toContainEqual(
      expect.objectContaining({ messageId: freshMessage.messageId, text: "Nuevo incidente" }),
    );

    await t.run((ctx) => ctx.db.delete(reviewerId));
    await expect(support.query(api.messageSupport.listPendingReports, {})).resolves.toBeNull();
    await expect(
      support.mutation(api.messageSupport.markReportReviewed, reviewArgs),
    ).rejects.toThrow("No tienes acceso a los reportes");
  });
});

describe("Unread counters", () => {
  test("keeps the tab badge total in sync across concurrent sends and reads", async () => {
    const { customer, owner, orderThread, businessThread } = await setupGuardrailThreads();

    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        customer.client.mutation(api.messages.sendMessage, {
          threadId: index % 2 === 0 ? orderThread : businessThread,
          text: `Mensaje ${index}`,
        }),
      ),
    );

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(8);
    await expect(customer.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);

    const ownerThreads = await owner.client.query(api.messages.listThreads, {});
    expect(ownerThreads.map(({ unreadCount }) => unreadCount)).toEqual([4, 4]);

    await Promise.all([
      owner.client.mutation(api.messages.markRead, { threadId: orderThread }),
      customer.client.mutation(api.messages.sendMessage, {
        threadId: businessThread,
        text: "Uno más",
      }),
    ]);

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(5);

    await owner.client.mutation(api.messages.sendMessage, {
      threadId: businessThread,
      text: "Respuesta",
    });

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);
    await expect(customer.client.query(api.messages.unreadTotal, {})).resolves.toBe(1);
  });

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

    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(0);

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messages.backfillUnreadCounters, {});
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
  test("counts the same conversations the inbox can show, even past 50 threads", async () => {
    const { t, owner } = await setupGuardrailThreads();

    await t.run(async (ctx) => {
      for (let index = 0; index < 55; index += 1) {
        const customerId = await ctx.db.insert("users", {
          authUserId: `inbox-customer-${index}`,
          displayName: `Customer ${index}`,
          phoneVerified: false,
          createdAt: index,
          updatedAt: index,
        });

        const threadId = await ctx.db.insert("messageThreads", {
          customerId,
          ownerId: owner.userId,
          channel: "app",
          lastMessageAt: index,
          createdAt: index,
          updatedAt: index,
        });

        await ctx.db.insert("messages", {
          threadId,
          senderId: customerId,
          text: "Hola",
          createdAt: index,
        });

        await ctx.db.patch(threadId, { ownerUnread: 1, customerUnread: 0 });
      }
    });

    const inbox = await owner.client.query(api.messages.listThreads, { limit: 50 });
    const visibleUnread = inbox.reduce((sum, thread) => sum + thread.unreadCount, 0);

    expect(inbox).toHaveLength(50);
    await expect(owner.client.query(api.messages.unreadTotal, {})).resolves.toBe(visibleUnread);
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
      await t.mutation(internal.messages.backfillUnreadCounters, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      ownerUnread: 150,
      customerUnread: 0,
    });
  });
  test("records an oversized merge as deferred and resumes it when the viewer reads", async () => {
    const { t, customer, owner, orderThread } = await setupGuardrailThreads();

    const legacyId = await t.run(async (ctx) => {
      await ctx.db.patch(orderThread, { personalPairKey: undefined, ownerUnread: undefined });

      for (let index = 0; index < 5001; index += 1) {
        await ctx.db.insert("messages", {
          threadId: orderThread,
          senderId: customer.userId,
          text: "Pendiente",
          createdAt: index,
        });
      }

      const threadId = await ctx.db.insert("messageThreads", {
        ownerId: owner.userId,
        customerId: customer.userId,
        channel: "app",
        createdAt: 5002,
        updatedAt: 5002,
        lastMessageAt: 5002,
      });

      await ctx.db.insert("messages", {
        threadId,
        senderId: customer.userId,
        text: "Legacy",
        createdAt: 5002,
      });

      return threadId;
    });

    vi.useFakeTimers();

    try {
      await t.mutation(internal.messages.consolidatePersonalThreads, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const deferred = await t.query(internal.messages.personalThreadConsolidationProgress, {});
      expect(deferred.counts.deferred).toBe(1);
      await owner.client.mutation(api.messages.markRead, { threadId: legacyId });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const completed = await t.query(internal.messages.personalThreadConsolidationProgress, {});
      expect(completed.counts).toMatchObject({ deferred: 0, complete: 1 });
      await expect(
        owner.client.query(api.messages.getThread, { threadId: legacyId }),
      ).resolves.toMatchObject({
        threadId: orderThread,
        unreadCount: 0,
      });
    } finally {
      vi.useRealTimers();
    }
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
      await t.mutation(internal.messages.backfillUnreadCounters, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    await expect(t.run((ctx) => ctx.db.get(orderThread))).resolves.toMatchObject({
      ownerUnread: 2,
    });
  });
});
