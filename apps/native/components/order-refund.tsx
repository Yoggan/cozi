import { api } from "@cozi/backend/convex/_generated/api";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { randomUUID } from "expo-crypto";
import { getDocumentAsync } from "expo-document-picker";
import type { DocumentPickerAsset } from "expo-document-picker";
import { File } from "expo-file-system";
import { Button, Text, useToast } from "heroui-native";
import { useRef, useState } from "react";
import { Linking, TextInput, View } from "react-native";

import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";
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
  orderActivity,
  privateTypes,
  customerRefundStatus,
  requestReasons,
  requestStatus,
} from "../../shared/refund-order";

type Order = NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;

const panel = "mt-3 gap-3 rounded-2xl border border-border bg-surface p-4";
const detail = "text-sm text-muted";

function date(timestamp: number) {
  return new Date(timestamp).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
}

function selected<T>(choice: T | undefined): T {
  if (choice === undefined) {
    throw new ConvexError("Selecciona una opción.");
  }

  return choice;
}

async function evidenceFiles<T extends string>(
  assets: Array<DocumentPickerAsset>,
  allowed: ReadonlyArray<T>,
) {
  return Promise.all(
    assets.map(async (asset) => {
      const file = asset.file ?? new File(asset.uri);
      const mime = asset.mimeType || file.type;

      if (!isFileType(allowed, mime) || file.size === 0 || file.size > maxEvidenceBytes) {
        throw new ConvexError("Revisa el formato. Cada archivo puede pesar hasta 1 MB.");
      }

      return { contentType: mime, bytes: await file.arrayBuffer() };
    }),
  );
}

function RefundAction<T extends string, Result extends object | null | void>({
  label,
  confirm,
  description,
  choices,
  choiceLabel,
  noteLabel,
  fileTypes,
  filesRequired = false,
  enabled = true,
  onSubmit,
}: {
  label: string;
  confirm?: string;
  description?: string;
  choices?: Record<T, string>;
  choiceLabel?: string;
  noteLabel?: string;
  fileTypes?: ReadonlyArray<string>;
  filesRequired?: boolean;
  enabled?: boolean;
  onSubmit: (inputs: {
    choice?: T;
    note: string;
    files: Array<DocumentPickerAsset>;
    uploadKey: string;
  }) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<T>();
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<Array<DocumentPickerAsset>>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const uploadKey = useRef<string | null>(null);
  const { toast } = useToast();

  function reset() {
    setOpen(false);
    setChoice(undefined);
    setNote("");
    setFiles([]);
    setError("");
    uploadKey.current = null;
  }

  async function chooseFiles() {
    if (working.current || !fileTypes) {
      return;
    }

    working.current = true;
    setBusy(true);
    setError("");

    try {
      const result = await getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        base64: false,
        type: [...fileTypes],
      });

      if (result.canceled) {
        return;
      }

      if (
        result.assets.length > 3 ||
        result.assets.some((asset) => (asset.size ?? 0) > maxEvidenceBytes)
      ) {
        throw new ConvexError("Adjunta hasta 3 archivos de 1 MB cada uno.");
      }

      setFiles(result.assets);
      uploadKey.current = null;
    } catch (error_) {
      setError(getErrorMessage(error_, "No pudimos abrir los archivos."));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (working.current) {
      return;
    }

    working.current = true;
    setBusy(true);
    setError("");

    try {
      uploadKey.current ??= randomUUID();

      const result = await onSubmit({
        choice,
        note: note.trim(),
        files,
        uploadKey: uploadKey.current,
      });

      if (result && "outcome" in result && result.outcome === "replayed") {
        toast.show({ label: "La evidencia ya se había enviado." });
      } else if (
        result &&
        typeof result === "object" &&
        "applied" in result &&
        result.applied === false
      ) {
        toast.show({ label: "El estado ya estaba actualizado." });
      } else {
        toast.show({ variant: "success", label: "Cambios guardados" });
      }

      reset();
    } catch (error_) {
      setError(getErrorMessage(error_, "No pudimos guardar los cambios. Intenta de nuevo."));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  if (!open) {
    return enabled ? (
      <Button variant="secondary" onPress={() => setOpen(true)}>
        <Button.Label>{label}</Button.Label>
      </Button>
    ) : null;
  }

  return (
    <View className="gap-3 rounded-xl border border-border p-3">
      <Text className="font-semibold text-foreground">{label}</Text>
      {description && <Text className={detail}>{description}</Text>}
      {choices && (
        <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel={choiceLabel}>
          <Text className={detail}>{choiceLabel}</Text>
          {Object.keys(choices).map(
            (value) =>
              hasOption(choices, value) && (
                <Button
                  key={value}
                  variant={choice === value ? "primary" : "secondary"}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: choice === value }}
                  isDisabled={busy}
                  onPress={() => setChoice(value)}
                >
                  <Button.Label>{choices[value]}</Button.Label>
                </Button>
              ),
          )}
        </View>
      )}
      {noteLabel && (
        <>
          <Text className={detail}>{noteLabel}</Text>
          <TextInput
            value={note}
            onChangeText={(value) => {
              uploadKey.current = null;
              setNote(value);
            }}
            accessibilityLabel={noteLabel}
            multiline
            maxLength={2000}
            editable={!busy}
            className="min-h-24 rounded-xl border border-border p-3 text-foreground"
            textAlignVertical="top"
          />
        </>
      )}
      {fileTypes && (
        <>
          <Button variant="secondary" isDisabled={busy} onPress={() => void chooseFiles()}>
            <Button.Label>{files.length ? "Cambiar archivos" : "Elegir archivos"}</Button.Label>
          </Button>
          {files.map((file, index) => (
            <Text key={index} className={detail}>
              {file.name}
            </Text>
          ))}
        </>
      )}
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger">
          {error}
        </Text>
      ) : null}
      <Button
        isDisabled={
          busy ||
          (!!choices && !choice) ||
          (!!noteLabel && !note.trim()) ||
          (filesRequired && !files.length)
        }
        onPress={() => void submit()}
      >
        <Button.Label>{busy ? "Espera un momento…" : (confirm ?? label)}</Button.Label>
      </Button>
      <Button variant="ghost" isDisabled={busy} onPress={reset}>
        <Button.Label>Cancelar</Button.Label>
      </Button>
    </View>
  );
}

function EvidenceAction({
  publicId,
  visibility,
  refundId,
  enabled,
}: {
  publicId: string;
  visibility: "shareable" | "private";
  refundId?: NonNullable<Order["refund"]>["refundId"];
  enabled: boolean;
}) {
  const submit = useAction(api.refunds.submitEvidence);
  const linkRefund = useMutation(api.refunds.linkRefund);
  const allowed = visibility === "private" ? privateTypes : imageTypes;

  const label = refundId
    ? "Vincular este reembolso a la solicitud"
    : visibility === "private"
      ? "Enviar documentos privados a Soporte"
      : "Enviar evidencia para compartir";

  return (
    <RefundAction
      label={label}
      enabled={enabled}
      noteLabel={refundId ? "Nota para revisión de Soporte" : undefined}
      confirm={refundId ? "Vincular reembolso" : "Enviar archivos"}
      description={
        visibility === "private"
          ? "Solo Soporte verá los archivos. PDF, PNG, JPEG o WebP. Hasta 3 archivos de 1 MB."
          : "Soporte revisará los originales antes de compartirlos. Hasta 3 imágenes de 1 MB."
      }
      fileTypes={allowed}
      filesRequired={!refundId}
      onSubmit={async ({ files, note, uploadKey }) => {
        if (refundId && !files.length) {
          const result = await linkRefund({ publicId, refundId, note });

          if (!result.linked) {
            throw new ConvexError(evidenceRejectionMessage(result.status));
          }

          return result;
        }

        const result = await submit({
          publicId,
          visibility,
          uploadKey,
          files: await evidenceFiles(files, allowed),
          link: refundId ? { refundId, note } : undefined,
        });

        if (result.outcome === "rejected") {
          throw new ConvexError(evidenceRejectionMessage(result.status));
        }

        return result;
      }}
    />
  );
}

export function OrderRefund({ order }: { order: Order }) {
  const { publicId, refundRequest: request, refund, refundEligibility: eligibility } = order;
  const seller = order.direction === "in";
  const submitRequest = useAction(api.orders.requestRefund);
  const respond = useMutation(api.orders.respondToRefundRequest);
  const alternative = useMutation(api.orders.respondToRefundAlternative);
  const reopen = useMutation(api.orders.reopenRefundRequest);
  const start = useMutation(api.refunds.startRefund);
  const authorize = useMutation(api.refunds.completeSellerAction);
  const receipt = useMutation(api.refunds.respondToReceipt);
  const [evidenceError, setEvidenceError] = useState(false);
  const decision = request?.supportDecision?.decision;

  if (!eligibility && !request && !refund) {
    return null;
  }

  return (
    <View className={panel}>
      <Text accessibilityRole="header" className="font-semibold text-foreground">
        Reembolso
      </Text>
      {order.refundActionNeeded && (
        <Text className="text-sm font-semibold text-foreground">Acción necesaria</Text>
      )}
      {request && (
        <View className="gap-1" accessibilityLiveRegion="polite">
          <Text className="text-sm font-semibold text-foreground">
            Solicitud · {requestStatus[request.status]}
          </Text>
          {(request.reasonCode || request.reason) && (
            <Text className={detail}>
              {request.reasonCode ? requestReasons[request.reasonCode] : request.reason}
            </Text>
          )}
          {request.notes && <Text className={detail}>{request.notes}</Text>}
          {request.sellerNote && (
            <Text className={detail}>Respuesta del vendedor · {request.sellerNote}</Text>
          )}
          {seller && request.sellerLinkNote && (
            <Text className={detail}>Nota del reembolso vinculado · {request.sellerLinkNote}</Text>
          )}
          {request.sellerDeclineReason && (
            <Text className={detail}>
              Motivo del rechazo · {declineReasons[request.sellerDeclineReason]}
            </Text>
          )}
          {request.escalationReason && (
            <Text className={detail}>{events[request.escalationReason]}</Text>
          )}
          {decision && (
            <Text className={detail}>
              Soporte {decision.kind === "approve" ? "aprobó" : "denegó"} la solicitud.{" "}
              {decision.kind === "approve"
                ? approveReasons[decision.reason]
                : denyReasons[decision.reason]}
            </Text>
          )}
          {request.status === "awaiting_seller" &&
            typeof request.sellerResponseDueAt === "number" && (
              <Text className={detail}>
                Respuesta del vendedor antes del {date(request.sellerResponseDueAt)}
              </Text>
            )}
          {request.alternative && (
            <Text className={detail}>
              Alternativa · {alternatives[request.alternative.resolution]}
              {request.status === "awaiting_buyer" &&
                typeof request.alternative.responseDueAt === "number" &&
                ` · Responde antes del ${date(request.alternative.responseDueAt)}`}
            </Text>
          )}
          {request.evidencePendingReview && (
            <Text className={detail}>Evidencia pendiente de revisión por Soporte.</Text>
          )}
        </View>
      )}
      {refund && (
        <View className="gap-1" accessibilityLiveRegion="polite">
          <Text className="text-sm font-semibold text-foreground">
            Transferencia · {customerRefundStatus[refund.status]}
          </Text>
          <Text className={detail}>
            {formatMxn(refund.amountCents)} {refund.currency}
          </Text>
          {refund.followUp && <Text className={detail}>{events[refund.followUp]}</Text>}
          {refund.status === "awaiting_seller_action" &&
            typeof refund.sellerActionDueAt === "number" && (
              <Text className={detail}>
                Autorización antes del {date(refund.sellerActionDueAt)}
              </Text>
            )}
          {refund.receipt && (
            <Text className={detail}>Enviado el {date(refund.receipt.sentAt)}</Text>
          )}
          {refund.status === "sent" &&
            typeof refund.receiptDueAt === "number" &&
            !refund.followUp && (
              <Text className={detail}>
                Confirma la recepción antes del {date(refund.receiptDueAt)}
              </Text>
            )}
          {typeof refund.receipt?.receivedAt === "number" && (
            <Text className={detail}>
              Confirmado por {refund.receipt.confirmedBy === "support" ? "Soporte" : "el comprador"}{" "}
              el {date(refund.receipt.receivedAt)}
            </Text>
          )}
        </View>
      )}
      {eligibility?.canRequest && (
        <RefundAction
          label="Solicitar reembolso"
          confirm="Enviar solicitud"
          description={`Importe completo ${formatMxn(eligibility.amountCents)}. Adjuntaremos el pedido y su pago original. Añade hasta 3 imágenes de 1 MB para revisión.`}
          choices={requestReasons}
          choiceLabel="Motivo"
          noteLabel="Notas"
          fileTypes={imageTypes}
          filesRequired
          onSubmit={async ({ choice, note, files }) => {
            const reasonCode = selected(choice);

            return submitRequest({
              publicId,
              reasonCode,
              reason: requestReasons[reasonCode],
              notes: note,
              evidence: await evidenceFiles(files, imageTypes),
            });
          }}
        />
      )}
      {seller && request?.status === "awaiting_seller" && (
        <>
          <RefundAction
            label="Aprobar solicitud"
            description={`Se aprueba el importe completo de ${formatMxn(request.amountCents)}.`}
            onSubmit={() => respond({ publicId, decision: { kind: "approve" } })}
          />
          <RefundAction
            label="Proponer una alternativa"
            confirm="Enviar alternativa"
            choices={alternatives}
            choiceLabel="Alternativa"
            onSubmit={({ choice }) =>
              respond({
                publicId,
                decision: { kind: "propose_alternative", resolution: selected(choice) },
              })
            }
          />
          <RefundAction
            label="Rechazar solicitud"
            confirm="Rechazar y enviar a Soporte"
            choices={declineReasons}
            choiceLabel="Motivo"
            noteLabel="Nota para Soporte"
            onSubmit={({ choice, note }) =>
              respond({ publicId, decision: { kind: "decline", reason: selected(choice), note } })
            }
          />
        </>
      )}
      {!seller && request?.status === "awaiting_buyer" && (
        <>
          <RefundAction
            label="Aceptar alternativa"
            description="La solicitud quedará cerrada."
            onSubmit={() => alternative({ publicId, response: "accept" })}
          />
          <RefundAction
            label="Rechazar alternativa"
            confirm="Enviar a Soporte"
            description="Soporte revisará la solicitud y la evidencia del pedido."
            onSubmit={() => alternative({ publicId, response: "reject" })}
          />
        </>
      )}
      {!seller && request?.status === "closed_without_confirmation" && (
        <RefundAction
          label="Reabrir solicitud"
          confirm="Enviar a Soporte"
          description="Soporte revisará la misma solicitud."
          onSubmit={() => reopen({ publicId })}
        />
      )}
      {eligibility?.canStart && (
        <RefundAction
          label="Iniciar reembolso"
          description={`Soporte coordinará la devolución completa de ${formatMxn(eligibility.amountCents)}.`}
          onSubmit={() => start({ publicId })}
        />
      )}
      {seller && refund && (
        <EvidenceAction
          key={`${publicId}-link`}
          publicId={publicId}
          visibility="shareable"
          refundId={refund.refundId}
          enabled={order.canLinkRefund}
        />
      )}
      {seller && refund?.instruction && (
        <RefundAction
          label="Autorizar devolución"
          confirm="Autorizar transferencia simulada"
          description="Autoriza la devolución al medio de pago original en el proveedor de prueba."
          onSubmit={() => authorize({ publicId })}
        />
      )}
      {!seller && refund?.status === "sent" && (
        <>
          <RefundAction
            label="Confirmar que lo recibí"
            confirm="Confirmar recepción"
            description="Confirma cuando veas el importe en tu cuenta."
            onSubmit={() => receipt({ publicId, response: "received" })}
          />
          {refund.followUp !== "buyer_reported_nonreceipt" && (
            <RefundAction
              label="No recibí el reembolso"
              confirm="Reportar a Soporte"
              description="Soporte dará seguimiento a la transferencia."
              onSubmit={() => receipt({ publicId, response: "not_received" })}
            />
          )}
        </>
      )}
      {typeof order.refundEvidenceRequestedAt === "number" && (
        <Text className="font-semibold text-foreground">
          Soporte te pidió evidencia el {date(order.refundEvidenceRequestedAt)}.
        </Text>
      )}
      <EvidenceAction
        key={`${publicId}-private`}
        publicId={publicId}
        visibility="private"
        enabled={order.refundEvidenceCanSubmit}
      />
      <EvidenceAction
        key={`${publicId}-shareable`}
        publicId={publicId}
        visibility="shareable"
        enabled={order.refundEvidenceCanSubmit}
      />
      {order.refundEvidence.length > 0 && (
        <View className="gap-2 border-t border-border pt-3">
          <Text className="text-sm font-semibold text-foreground">
            Evidencia compartida por Soporte
          </Text>
          {order.refundEvidence.map(({ summary, imageUrl, releasedAt }, index) => (
            <View key={`${releasedAt}-${index}`} className="gap-1">
              <Text className={detail}>{summary}</Text>
              {imageUrl && (
                <Button
                  variant="secondary"
                  onPress={() => {
                    setEvidenceError(false);
                    void Linking.openURL(imageUrl).catch(() => setEvidenceError(true));
                  }}
                >
                  <Button.Label>Abrir copia redactada</Button.Label>
                </Button>
              )}
            </View>
          ))}
          {evidenceError && (
            <Text accessibilityRole="alert" className="text-sm text-danger">
              No pudimos abrir la copia redactada.
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

export function BusinessOrderActivity({ order }: { order: Order }) {
  const activity = orderActivity(order, order.refundRequest, order.refund);

  return (
    <View className={panel}>
      <Text accessibilityRole="header" className="font-semibold text-foreground">
        Actividad del pedido
      </Text>
      {activity.map(({ label, at, record }, index) => (
        <View key={`${label}-${at}-${index}`} className="gap-1 border-t border-border pt-2">
          <Text className="text-sm text-foreground">{label}</Text>
          <Text className="text-xs text-muted">
            {record ? `${record} · ` : ""}
            {date(at)}
          </Text>
        </View>
      ))}
    </View>
  );
}
