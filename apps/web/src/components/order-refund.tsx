import { api } from "@cozi/backend/convex/_generated/api";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { Amount, Field, Form, field } from "@/components/cozi";
import { dateTime } from "@/lib/cozi";
import type { orderActivity } from "../../../shared/refund-order";
import {
  alternatives,
  approveReasons,
  declineReasons,
  denyReasons,
  events,
  evidenceRejectionMessage,
  hasOption,
  imageTypes,
  isFileType,
  maxEvidenceBytes,
  privateTypes,
  customerRefundStatus,
  requestReasons,
  requestStatus,
} from "../../../shared/refund-order";

type Order = NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;

type Decision = NonNullable<NonNullable<Order["refundRequest"]>["supportDecision"]>;

export const imageAccept = imageTypes.join(",");

export function Choice<T extends string>({
  label,
  options,
}: {
  label: string;
  options: Record<T, string>;
}) {
  return (
    <label className="field">
      {label}
      <select name="choice" className="field-control" required defaultValue="">
        <option value="" disabled>
          Selecciona una opción
        </option>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {String(text)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function readChoice<T extends string>(data: FormData, options: Record<T, string>): T {
  const value = field(data, "choice");

  if (!hasOption(options, value)) {
    throw new ConvexError("Selecciona una opción.");
  }

  return value;
}

export function Notes({ label = "Notas", onChange }: { label?: string; onChange?: () => void }) {
  return (
    <label className="field">
      {label}
      <textarea
        name="note"
        required
        maxLength={2000}
        rows={3}
        className="field-control"
        onChange={onChange}
      />
    </label>
  );
}

export async function readFiles<T extends string>(
  data: FormData,
  allowed: ReadonlyArray<T>,
  required = true,
) {
  const selected = data
    .getAll("files")
    .filter((value): value is File => typeof value !== "string" && value.name !== "");

  if ((required && selected.length === 0) || selected.length > 3) {
    throw new ConvexError("Adjunta entre 1 y 3 archivos.");
  }

  return Promise.all(
    selected.map(async (file) => {
      if (!isFileType(allowed, file.type) || file.size === 0 || file.size > maxEvidenceBytes) {
        throw new ConvexError("Revisa el formato. Cada archivo puede pesar hasta 1 MB.");
      }

      return { contentType: file.type, bytes: await file.arrayBuffer() };
    }),
  );
}

export function RefundAction<Result extends object | null | void>({
  label,
  children,
  confirm,
  enabled = true,
  onDiscard,
  onSubmit,
}: {
  label: string;
  children?: ReactNode;
  confirm?: string;
  enabled?: boolean;
  onDiscard?: () => void;
  onSubmit: (data: FormData) => Promise<Result>;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [submission, setSubmission] = useState(0);

  function closeAndReset() {
    if (details.current) {
      details.current.open = false;
    }

    setOpen(false);
    setHasDraft(false);
    setSubmission((value) => value + 1);
  }

  return (
    <details
      ref={details}
      hidden={!enabled && !open && !hasDraft}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      onChange={onDiscard && (() => setHasDraft(true))}
      className="rounded-md border bg-background px-3 py-2"
    >
      <summary className="cursor-pointer py-1 text-sm font-semibold">{label}</summary>
      <Form
        key={submission}
        className="mt-3"
        submit={confirm ?? label}
        onSubmit={async (data) => {
          if (onDiscard) {
            setHasDraft(true);
          }

          const result = await onSubmit(data);

          if (result && "outcome" in result && result.outcome === "replayed") {
            toast.info("La evidencia ya se había enviado.");
          } else if (
            result &&
            typeof result === "object" &&
            "applied" in result &&
            result.applied === false
          ) {
            toast.info("El estado ya estaba actualizado.");
          } else {
            toast.success("Cambios guardados");
          }

          closeAndReset();
        }}
      >
        {children}
        {hasDraft && onDiscard && (
          <button
            type="button"
            className="justify-self-start text-sm underline"
            onClick={() => {
              onDiscard();
              closeAndReset();
            }}
          >
            Descartar borrador
          </button>
        )}
      </Form>
    </details>
  );
}

export function EvidenceUpload({
  publicId,
  label,
  visibility,
  asSupport,
  refundId,
  enabled,
}: {
  publicId: string;
  label: string;
  visibility: "private" | "shareable";
  asSupport?: boolean;
  refundId?: NonNullable<Order["refund"]>["refundId"];
  enabled?: boolean;
}) {
  const submit = useAction(api.refunds.submitEvidence);
  const linkRefund = useMutation(api.refunds.linkRefund);
  const uploadKey = useRef<string | null>(null);
  const allowed = visibility === "private" ? privateTypes : imageTypes;

  const resetUploadKey = () => {
    uploadKey.current = null;
  };

  return (
    <RefundAction
      label={label}
      enabled={enabled}
      onDiscard={resetUploadKey}
      confirm={refundId ? "Vincular reembolso" : "Enviar archivos"}
      onSubmit={async (data) => {
        const files = await readFiles(data, allowed, !refundId);
        const note = field(data, "note");

        if (refundId && !files.length) {
          const result = await linkRefund({ publicId, refundId, note });

          if (!result.linked) {
            throw new ConvexError(evidenceRejectionMessage(result.status));
          }

          return result;
        }

        uploadKey.current ??= crypto.randomUUID();

        const result = await submit({
          publicId,
          visibility,
          asSupport,
          uploadKey: uploadKey.current,
          files,
          link: refundId ? { refundId, note } : undefined,
        });

        if (result.outcome === "rejected") {
          throw new ConvexError(evidenceRejectionMessage(result.status));
        }

        resetUploadKey();

        return result;
      }}
    >
      {refundId && <Notes label="Nota para revisión de Soporte" onChange={resetUploadKey} />}
      <Field
        name="files"
        label={refundId ? "Imágenes (opcional)" : "Archivos"}
        type="file"
        multiple
        accept={allowed.join(",")}
        required={!refundId}
        onChange={resetUploadKey}
        hint={
          visibility === "private"
            ? "Solo Soporte verá los archivos. PDF, PNG, JPEG o WebP. Hasta 3 archivos de 1 MB."
            : "Soporte revisará los originales antes de compartir un resumen o una copia redactada. Hasta 3 imágenes de 1 MB."
        }
      />
    </RefundAction>
  );
}

export function DecisionSummary({ value }: { value: Decision }) {
  const { decision, at } = value;

  return (
    <p>
      Soporte {decision.kind === "approve" ? "aprobó" : "denegó"} la solicitud.{" "}
      {decision.kind === "approve" ? approveReasons[decision.reason] : denyReasons[decision.reason]}{" "}
      · {dateTime(at)}
    </p>
  );
}

export function Activity({ history }: { history: ReturnType<typeof orderActivity> }) {
  return (
    <ol className="divide-y border-t">
      {history.map(({ label, at, record }, index) => (
        <li
          key={`${label}-${at}-${index}`}
          className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 text-sm"
        >
          <span>
            {label}
            {record && <span className="ml-2 text-xs text-muted-foreground">{record}</span>}
          </span>
          <time className="text-xs text-muted-foreground" dateTime={new Date(at).toISOString()}>
            {dateTime(at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function OrderRefund({ order }: { order: Order }) {
  const { publicId, refundRequest: request, refund, refundEligibility: eligibility } = order;
  const seller = order.direction === "in";
  const requestRefund = useAction(api.orders.requestRefund);
  const respond = useMutation(api.orders.respondToRefundRequest);
  const alternative = useMutation(api.orders.respondToRefundAlternative);
  const reopen = useMutation(api.orders.reopenRefundRequest);
  const start = useMutation(api.refunds.startRefund);
  const authorize = useMutation(api.refunds.completeSellerAction);
  const receipt = useMutation(api.refunds.respondToReceipt);

  if (!eligibility && !request && !refund) {
    return null;
  }

  return (
    <section aria-label="Reembolso" className="stack border-t border-dashed px-5 py-5 sm:px-7">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="section-title">Reembolso</h2>
        {order.refundActionNeeded && (
          <span className="text-sm font-semibold text-foreground">Acción necesaria</span>
        )}
      </div>
      {request && (
        <div className="space-y-1 text-sm" aria-live="polite">
          <h3 className="font-semibold">Solicitud · {requestStatus[request.status]}</h3>
          {request.reasonCode && <p>{requestReasons[request.reasonCode]}</p>}
          {request.reason && !request.reasonCode && <p className="break-words">{request.reason}</p>}
          {request.notes && <p className="whitespace-pre-wrap break-words">{request.notes}</p>}
          {request.sellerNote && (
            <p className="whitespace-pre-wrap break-words">
              Respuesta del vendedor · {request.sellerNote}
            </p>
          )}
          {seller && request.sellerLinkNote && (
            <p className="whitespace-pre-wrap break-words">
              Nota del reembolso vinculado · {request.sellerLinkNote}
            </p>
          )}
          {request.sellerDeclineReason && (
            <p>Motivo del rechazo · {declineReasons[request.sellerDeclineReason]}</p>
          )}
          {request.escalationReason && <p>{events[request.escalationReason]}</p>}
          {request.supportDecision && <DecisionSummary value={request.supportDecision} />}
          {request.status === "awaiting_seller" &&
            typeof request.sellerResponseDueAt === "number" && (
              <p>Respuesta del vendedor antes del {dateTime(request.sellerResponseDueAt)}</p>
            )}
          {request.alternative && (
            <p>
              Alternativa · {alternatives[request.alternative.resolution]}
              {request.status === "awaiting_buyer" &&
                typeof request.alternative.responseDueAt === "number" &&
                ` · Responde antes del ${dateTime(request.alternative.responseDueAt)}`}
            </p>
          )}
          {request.evidencePendingReview && (
            <p className="text-muted-foreground">Evidencia pendiente de revisión por Soporte.</p>
          )}
        </div>
      )}
      {refund && (
        <div className="space-y-1 text-sm" aria-live="polite">
          <h3 className="font-semibold">Transferencia · {customerRefundStatus[refund.status]}</h3>
          <p>
            <Amount cents={refund.amountCents} /> {refund.currency}
          </p>
          {refund.followUp && <p>{events[refund.followUp]}</p>}
          {refund.status === "awaiting_seller_action" &&
            typeof refund.sellerActionDueAt === "number" && (
              <p>Autorización antes del {dateTime(refund.sellerActionDueAt)}</p>
            )}
          {refund.receipt && <p>Enviado el {dateTime(refund.receipt.sentAt)}</p>}
          {refund.status === "sent" &&
            typeof refund.receiptDueAt === "number" &&
            !refund.followUp && (
              <p>Confirma la recepción antes del {dateTime(refund.receiptDueAt)}</p>
            )}
          {typeof refund.receipt?.receivedAt === "number" && (
            <p>
              Confirmado por {refund.receipt.confirmedBy === "support" ? "Soporte" : "el comprador"}{" "}
              el {dateTime(refund.receipt.receivedAt)}
            </p>
          )}
        </div>
      )}
      {eligibility?.canRequest && (
        <RefundAction
          label="Solicitar reembolso"
          confirm="Enviar solicitud"
          onSubmit={async (data) => {
            const reasonCode = readChoice(data, requestReasons);

            return requestRefund({
              publicId,
              reasonCode,
              reason: requestReasons[reasonCode],
              notes: field(data, "note"),
              evidence: await readFiles(data, imageTypes),
            });
          }}
        >
          <p>
            Importe completo <Amount cents={eligibility.amountCents} /> {eligibility.currency}.
            Adjuntaremos el pedido y su pago original.
          </p>
          <Choice label="Motivo" options={requestReasons} />
          <Notes />
          <Field
            name="files"
            label="Imágenes de evidencia"
            type="file"
            multiple
            accept={imageAccept}
            required
            hint="Hasta 3 imágenes de 1 MB. Soporte revisará el material antes de compartirlo."
          />
        </RefundAction>
      )}
      {seller && request?.status === "awaiting_seller" && (
        <>
          <RefundAction
            label="Aprobar solicitud"
            onSubmit={() => respond({ publicId, decision: { kind: "approve" } })}
          >
            <p>
              Se aprueba el importe completo de <Amount cents={request.amountCents} />.
            </p>
          </RefundAction>
          <RefundAction
            label="Proponer una alternativa"
            confirm="Enviar alternativa"
            onSubmit={(data) =>
              respond({
                publicId,
                decision: {
                  kind: "propose_alternative",
                  resolution: readChoice(data, alternatives),
                },
              })
            }
          >
            <Choice label="Alternativa" options={alternatives} />
          </RefundAction>
          <RefundAction
            label="Rechazar solicitud"
            confirm="Rechazar y enviar a Soporte"
            onSubmit={(data) =>
              respond({
                publicId,
                decision: {
                  kind: "decline",
                  reason: readChoice(data, declineReasons),
                  note: field(data, "note"),
                },
              })
            }
          >
            <Choice label="Motivo" options={declineReasons} />
            <Notes label="Nota para Soporte" />
          </RefundAction>
        </>
      )}
      {!seller && request?.status === "awaiting_buyer" && (
        <>
          <RefundAction
            label="Aceptar alternativa"
            onSubmit={() => alternative({ publicId, response: "accept" })}
          >
            <p>La solicitud quedará cerrada.</p>
          </RefundAction>
          <RefundAction
            label="Rechazar alternativa"
            confirm="Enviar a Soporte"
            onSubmit={() => alternative({ publicId, response: "reject" })}
          >
            <p>Soporte revisará la solicitud y la evidencia del pedido.</p>
          </RefundAction>
        </>
      )}
      {!seller && request?.status === "closed_without_confirmation" && (
        <RefundAction
          label="Reabrir solicitud"
          confirm="Enviar a Soporte"
          onSubmit={() => reopen({ publicId })}
        >
          <p>Soporte revisará la misma solicitud.</p>
        </RefundAction>
      )}
      {eligibility?.canStart && (
        <RefundAction label="Iniciar reembolso" onSubmit={() => start({ publicId })}>
          <p>
            Soporte coordinará la devolución completa de <Amount cents={eligibility.amountCents} />{" "}
            {eligibility.currency}.
          </p>
        </RefundAction>
      )}
      {seller && refund && (
        <EvidenceUpload
          key={`${publicId}-link`}
          publicId={publicId}
          label="Vincular este reembolso a la solicitud"
          visibility="shareable"
          refundId={refund.refundId}
          enabled={order.canLinkRefund}
        />
      )}
      {seller && refund?.instruction && (
        <RefundAction
          label="Autorizar devolución"
          confirm="Autorizar transferencia simulada"
          onSubmit={() => authorize({ publicId })}
        >
          <p>Autoriza la devolución al medio de pago original en el proveedor de prueba.</p>
        </RefundAction>
      )}
      {!seller && refund?.status === "sent" && (
        <>
          <RefundAction
            label="Confirmar que lo recibí"
            confirm="Confirmar recepción"
            onSubmit={() => receipt({ publicId, response: "received" })}
          >
            <p>Confirma cuando veas el importe en tu cuenta.</p>
          </RefundAction>
          {refund.followUp !== "buyer_reported_nonreceipt" && (
            <RefundAction
              label="No recibí el reembolso"
              confirm="Reportar a Soporte"
              onSubmit={() => receipt({ publicId, response: "not_received" })}
            >
              <p>Soporte dará seguimiento a la transferencia.</p>
            </RefundAction>
          )}
        </>
      )}
      {typeof order.refundEvidenceRequestedAt === "number" && (
        <p role="status" className="text-sm font-semibold">
          Soporte te pidió evidencia el {dateTime(order.refundEvidenceRequestedAt)}.
        </p>
      )}
      <EvidenceUpload
        key={`${publicId}-private`}
        publicId={publicId}
        label="Enviar documentos privados a Soporte"
        visibility="private"
        enabled={order.refundEvidenceCanSubmit}
      />
      <EvidenceUpload
        key={`${publicId}-shareable`}
        publicId={publicId}
        label="Enviar evidencia para compartir"
        visibility="shareable"
        enabled={order.refundEvidenceCanSubmit}
      />
      {order.refundEvidence.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Evidencia compartida por Soporte</h3>
          {order.refundEvidence.map(({ summary, imageUrl, releasedAt }, index) => (
            <div key={`${releasedAt}-${index}`} className="space-y-1 text-sm">
              <p className="whitespace-pre-wrap break-words">{summary}</p>
              {imageUrl && (
                <a className="underline" href={imageUrl} target="_blank" rel="noreferrer">
                  Abrir copia redactada
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
