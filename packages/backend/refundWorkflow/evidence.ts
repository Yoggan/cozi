import type { Infer } from "convex/values";
import { ConvexError, v } from "convex/values";

import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { action, internalMutation, internalQuery, mutation } from "../convex/_generated/server";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import { requireRefundParticipant } from "../convex/lib/refundIdentity";
import { withRefundUploads } from "../convex/lib/refundUploads";
import { notifyRefundUpdate } from "../convex/mobileNotifications";
import { refundEvidenceSourceValidator } from "../convex/schema";
import {
  caseEvidenceSubmissions,
  MAX_CASE_EVIDENCE_SUBMISSIONS,
  orderRefundRequest,
  orderRefundSupportCase,
} from "./records";
import { linkSellerRefund } from "./requests";
import { refreshSellerRefundAction } from "./sellerActions";
import { assignedSupportCase } from "./supportCases";

export const requestEvidence = mutation({
  args: { publicId: v.string(), from: v.union(v.literal("buyer"), v.literal("seller")) },
  handler: async (ctx, { publicId, from }) => {
    const { order, supportCase } = await assignedSupportCase(ctx, publicId);

    if (!supportCase.open) {
      throw new ConvexError("Este caso está cerrado");
    }

    const key = from === "buyer" ? "buyerEvidenceRequestedAt" : "sellerEvidenceRequestedAt";

    if (supportCase[key] === undefined) {
      const now = Date.now();
      await ctx.db.patch("refundSupportCases", supportCase._id, { [key]: now });

      if (from === "seller") {
        await refreshSellerRefundAction(ctx, order._id);
      }

      await notifyRefundUpdate(
        ctx,
        order._id,
        from,
        "evidence_requested",
        `evidence_requested:${now}`,
      );
    }
  },
});

const evidenceFields = {
  publicId: v.string(),
  uploadKey: v.string(),
  visibility: v.union(v.literal("shareable"), v.literal("private")),
};

const evidenceFiles = v.array(
  v.object({
    contentType: v.union(
      v.literal("image/png"),
      v.literal("image/jpeg"),
      v.literal("image/webp"),
      v.literal("application/pdf"),
    ),
    bytes: v.bytes(),
  }),
);

const evidenceUploadValidator = v.object({
  ...evidenceFields,
  asSupport: v.optional(v.boolean()),
  link: v.optional(v.object({ refundId: v.id("refunds"), note: v.string() })),
});

type RequestStatus = Doc<"refundRequests">["status"] | null;

type EvidenceUploadResult =
  | { outcome: "accepted"; evidenceId: Id<"refundEvidence">; status: RequestStatus }
  | { outcome: "replayed"; evidenceId: Id<"refundEvidence">; status: RequestStatus }
  | { outcome: "rejected"; evidenceId: null; status: RequestStatus };

async function evidenceContext(ctx: QueryCtx, publicId: string, asSupport: boolean) {
  if (asSupport) {
    const { order, supportCase } = await assignedSupportCase(ctx, publicId);

    return { order, role: "support" as const, supportCase };
  }

  const { order, role } = await requireRefundParticipant(ctx, publicId);
  const supportCase = await orderRefundSupportCase(ctx, order._id);

  return { order, role, supportCase };
}

async function prepareEvidenceUpload(
  ctx: QueryCtx,
  { publicId, uploadKey, asSupport, link }: Infer<typeof evidenceUploadValidator>,
) {
  const { order, role, supportCase } = await evidenceContext(ctx, publicId, asSupport ?? false);

  if (link && role !== "seller") {
    throw new ConvexError("Solo el vendedor puede vincular un reembolso");
  }

  const [existing, request] = await Promise.all([
    ctx.db
      .query("refundEvidence")
      .withIndex("by_orderId_and_role_and_uploadKey", (q) =>
        q.eq("orderId", order._id).eq("role", role).eq("uploadKey", uploadKey),
      )
      .unique(),
    orderRefundRequest(ctx, order._id),
  ]);

  const status = request?.status ?? null;

  const result: EvidenceUploadResult | null = existing
    ? { outcome: "replayed", evidenceId: existing._id, status }
    : supportCase?.open
      ? null
      : { outcome: "rejected", evidenceId: null, status };

  return { order, role, supportCase, status, result };
}

export const checkEvidenceUpload = internalQuery({
  args: evidenceUploadValidator.fields,
  handler: async (ctx, args): Promise<EvidenceUploadResult | null> =>
    (await prepareEvidenceUpload(ctx, args)).result,
});

export const submitEvidence = action({
  args: { ...evidenceUploadValidator.fields, files: evidenceFiles },
  handler: async (ctx, { files, ...args }): Promise<EvidenceUploadResult> => {
    if (
      !/^[A-Za-z0-9_-]{8,80}$/.test(args.uploadKey) ||
      files.length === 0 ||
      files.length > 3 ||
      files.some(
        ({ bytes, contentType }) =>
          bytes.byteLength === 0 ||
          bytes.byteLength > 1024 * 1024 ||
          (contentType === "application/pdf" && args.visibility !== "private"),
      ) ||
      (args.asSupport && args.visibility !== "private")
    ) {
      throw new ConvexError(
        "Adjunta de 1 a 3 archivos de hasta 1 MB. Los PDF se envían en privado.",
      );
    }

    const priorOutcome: EvidenceUploadResult | null = await ctx.runQuery(
      internal.refunds.checkEvidenceUpload,
      args,
    );

    if (priorOutcome) {
      return priorOutcome;
    }

    return withRefundUploads(ctx.storage, files, async (ids) => {
      const result: EvidenceUploadResult = await ctx.runMutation(internal.refunds.saveEvidence, {
        ...args,
        files: ids,
      });

      return { result, committed: result.outcome === "accepted" };
    });
  },
});

export const saveEvidence = internalMutation({
  args: { ...evidenceUploadValidator.fields, files: v.array(v.id("_storage")) },
  handler: async (ctx, { files, ...args }): Promise<EvidenceUploadResult> => {
    const { publicId, uploadKey, visibility, link } = args;
    const { order, role, supportCase, status, result } = await prepareEvidenceUpload(ctx, args);

    if (result) {
      return result;
    }

    const submissions = await caseEvidenceSubmissions(ctx, order._id);

    if (
      submissions.filter((entry) => entry.role === role).length >=
      MAX_CASE_EVIDENCE_SUBMISSIONS / 3
    ) {
      throw new ConvexError("Se alcanzó el límite de archivos para este caso");
    }

    const linking = link ? await linkSellerRefund(ctx, { publicId, ...link }) : null;

    if (linking && !linking.linked) {
      return { outcome: "rejected", evidenceId: null, status: linking.status };
    }

    const evidenceId = await ctx.db.insert("refundEvidence", {
      orderId: order._id,
      role,
      visibility,
      uploadKey,
      files,
      createdAt: Date.now(),
    });

    if (supportCase && role !== "support") {
      const key = role === "buyer" ? "buyerEvidenceRequestedAt" : "sellerEvidenceRequestedAt";
      await ctx.db.patch("refundSupportCases", supportCase._id, { [key]: undefined });

      if (role === "seller" && supportCase.sellerEvidenceRequestedAt !== undefined) {
        await refreshSellerRefundAction(ctx, order._id);
      }
    }

    return { outcome: "accepted", evidenceId, status: linking?.status ?? status };
  },
});

const releaseEvidenceFields = {
  publicId: v.string(),
  source: refundEvidenceSourceValidator,
  summary: v.union(v.string(), v.null()),
};

async function reviewEvidence(
  ctx: MutationCtx,
  {
    publicId,
    source,
    summary,
    redactedImage,
  }: {
    publicId: string;
    source: Infer<typeof refundEvidenceSourceValidator>;
    summary: string | null;
    redactedImage?: Id<"_storage">;
  },
) {
  const { order, reviewer } = await assignedSupportCase(ctx, publicId);
  const request = await orderRefundRequest(ctx, order._id);
  let sourceKey: string = source.kind;

  if (source.kind === "submission") {
    const entry = await ctx.db.get("refundEvidence", source.evidenceId);

    if (entry?.orderId !== order._id || entry.visibility !== "shareable") {
      throw new ConvexError("Solo puedes revisar material compartible de esta orden");
    }

    sourceKey = source.evidenceId;
  } else if (
    !request ||
    (source.kind === "seller_note" && !request.sellerNote) ||
    (source.kind === "seller_link_note" && !request.sellerLinkNote)
  ) {
    throw new ConvexError("No hay evidencia para revisar");
  }

  const clean = summary?.trim();

  const bankNumberPattern = /\d(?:[\s.-]*\d){9}/;

  if (summary !== null && (!clean || clean.length > 2000 || bankNumberPattern.test(clean))) {
    throw new ConvexError("Ingresa un resumen de hasta 2000 caracteres sin datos bancarios");
  }

  const existing = await ctx.db
    .query("refundEvidenceReviews")
    .withIndex("by_orderId_and_sourceKey", (q) =>
      q.eq("orderId", order._id).eq("sourceKey", sourceKey),
    )
    .unique();

  if (existing && existing.summary === clean && !existing.redactedImage && !redactedImage) {
    return { applied: false };
  }

  if (redactedImage) {
    const replacement = await ctx.db.system.get("_storage", redactedImage);

    const submissions = await caseEvidenceSubmissions(ctx, order._id);

    const originals = [...(request?.evidence ?? []), ...submissions.flatMap(({ files }) => files)];
    const metadata = await Promise.all(originals.map((id) => ctx.db.system.get("_storage", id)));

    if (
      !clean ||
      !replacement ||
      metadata.some((record) => record?.sha256 === replacement.sha256)
    ) {
      throw new ConvexError("Adjunta una copia con los datos privados ocultos");
    }

    if (existing?.redactedImage) {
      const previous = await ctx.db.system.get("_storage", existing.redactedImage);

      if (existing.summary === clean && previous?.sha256 === replacement.sha256) {
        return { applied: false };
      }
    }
  }

  const review = {
    disposition: clean ? ("released" as const) : ("withheld" as const),
    summary: clean,
    redactedImage,
    reviewerId: reviewer._id,
    reviewedAt: Date.now(),
  };

  if (existing) {
    await ctx.db.patch("refundEvidenceReviews", existing._id, review);

    if (existing.redactedImage) {
      await ctx.storage.delete(existing.redactedImage);
    }
  } else {
    await ctx.db.insert("refundEvidenceReviews", {
      orderId: order._id,
      source,
      sourceKey,
      ...review,
    });
  }

  return { applied: true };
}

export const releaseEvidence = mutation({
  args: releaseEvidenceFields,
  handler: reviewEvidence,
});

export const checkEvidenceRelease = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    await assignedSupportCase(ctx, publicId);

    return null;
  },
});

const pngSignatureStart = 0x89_50_4e_47;
const pngSignatureEnd = 0x0d_0a_1a_0a;

const pngChunk = {
  IHDR: 0x49_48_44_52,
  IEND: 0x49_45_4e_44,
  IDAT: 0x49_44_41_54,
  PLTE: 0x50_4c_54_45,
  tRNS: 0x74_52_4e_53,
};

function isRedactedPng(buffer: ArrayBuffer) {
  if (buffer.byteLength < 45 || buffer.byteLength > 1024 * 1024) {
    return false;
  }

  const view = new DataView(buffer);

  if (
    view.getUint32(0) !== pngSignatureStart ||
    view.getUint32(4) !== pngSignatureEnd ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== pngChunk.IHDR
  ) {
    return false;
  }

  const width = view.getUint32(16);
  const height = view.getUint32(20);

  if (!width || !height || width > 4096 || height > 4096) {
    return false;
  }

  let hasImageData = false;

  for (let offset = 33; offset + 12 <= buffer.byteLength;) {
    const size = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const end = offset + 12 + size;

    if (end > buffer.byteLength) {
      return false;
    }

    if (type === pngChunk.IEND) {
      return hasImageData && size === 0 && end === buffer.byteLength;
    }

    if (type === pngChunk.IDAT) {
      hasImageData = true;
    } else if (type !== pngChunk.PLTE && type !== pngChunk.tRNS) {
      return false;
    }

    offset = end;
  }

  return false;
}

export const releaseEvidenceWithImage = action({
  args: { ...releaseEvidenceFields, image: v.bytes() },
  handler: async (ctx, { image, ...args }): Promise<{ applied: boolean }> => {
    if (!isRedactedPng(image)) {
      throw new ConvexError("Adjunta un PNG de hasta 1 MB sin metadatos");
    }

    await ctx.runQuery(internal.refunds.checkEvidenceRelease, { publicId: args.publicId });

    return withRefundUploads(
      ctx.storage,
      [{ bytes: image, contentType: "image/png" }],
      async ([redactedImage]) => {
        const result: { applied: boolean } = await ctx.runMutation(
          internal.refunds.saveEvidenceRelease,
          { ...args, redactedImage },
        );

        return { result, committed: result.applied };
      },
    );
  },
});

export const saveEvidenceRelease = internalMutation({
  args: { ...releaseEvidenceFields, redactedImage: v.id("_storage") },
  handler: reviewEvidence,
});
