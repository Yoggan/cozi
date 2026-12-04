import { api } from "@cozi/backend/convex/_generated/api";
import { buttonVariants } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";

import { Amount, Empty, Field, Loading, Page, field } from "@/components/cozi";
import {
  Activity,
  Choice,
  DecisionSummary,
  EvidenceUpload,
  Notes,
  RefundAction,
  readChoice,
  readFiles,
} from "@/components/order-refund";
import { dateTime } from "@/lib/cozi";
import {
  alternatives,
  approveReasons,
  declineReasons,
  denyReasons,
  events,
  refundActivity,
  refundStatus,
  requestReasons,
  requestStatus,
} from "../../../../../shared/refund-order";

export const Route = createFileRoute("/_auth/refund-support/$publicId")({
  component: SupportCasePage,
});

type SupportCase = NonNullable<FunctionReturnType<typeof api.refunds.getSupportCase>>;

type EvidenceSource = FunctionArgs<typeof api.refunds.releaseEvidence>["source"];

const evidenceRole = { buyer: "Comprador", seller: "Vendedor", support: "Soporte" };

function SupportCasePage() {
  const { publicId } = Route.useParams();
  const access = useQuery(api.refunds.getViewerAccess, {});

  return (
    <Page title="Caso de Soporte" wide>
      {access === undefined ? (
        <Loading />
      ) : access.canReview ? (
        <>
          <Link to="/refund-support" className={buttonVariants({ variant: "secondary" })}>
            Volver a los casos
          </Link>
          <SupportCaseDetail key={publicId} publicId={publicId} />
        </>
      ) : (
        <Empty>Caso no disponible.</Empty>
      )}
    </Page>
  );
}

function SupportCaseDetail({ publicId }: { publicId: string }) {
  const entry = useQuery(api.refunds.getSupportCase, { publicId });
  const claim = useMutation(api.refunds.claimSupportCase);
  const release = useMutation(api.refunds.releaseSupportAssignment);
  const requestEvidence = useMutation(api.refunds.requestEvidence);
  const decide = useMutation(api.refunds.decideRequest);
  const issue = useMutation(api.refunds.issueMockInstruction);
  const markSent = useMutation(api.refunds.markMockSent);
  const verify = useMutation(api.refunds.verifyReceipt);

  if (entry === undefined) {
    return <Loading />;
  }

  if (!entry) {
    return <Empty>Caso no disponible.</Empty>;
  }

  const { request, refund } = entry;
  const canAct = entry.open && entry.assignedToMe;
  const sentAt = refund?.receipt?.sentAt;

  const receiptEvidence =
    refund?.status === "sent" && typeof sentAt === "number"
      ? entry.submissions.filter(
          (item) => item.visibility === "private" && item.createdAt >= sentAt,
        )
      : [];

  return (
    <>
      <section className="panel stack">
        <h2 className="section-title break-words">Pedido {publicId}</h2>
        <p>
          {entry.open ? "Caso abierto" : "Caso cerrado"} ·{" "}
          {entry.assignedToMe
            ? "Asignado a mí"
            : entry.assignedReviewerId
              ? "Asignado"
              : "Sin asignar"}
        </p>
        {entry.canClaim && (
          <RefundAction label="Asignarme el caso" onSubmit={() => claim({ publicId })} />
        )}
        {entry.assignedToMe && (
          <RefundAction label="Liberar asignación" onSubmit={() => release({ publicId })} />
        )}
      </section>
      {request && (
        <section className="panel stack">
          <h2 className="section-title">Solicitud · {requestStatus[request.status]}</h2>
          <p>
            Pago original <Amount cents={request.amountCents} />
          </p>
          <p>{request.reasonCode ? requestReasons[request.reasonCode] : request.reason}</p>
          <p className="whitespace-pre-wrap break-words">{request.notes}</p>
          {request.sellerNote && (
            <p className="whitespace-pre-wrap break-words">
              Nota del vendedor · {request.sellerNote}
            </p>
          )}
          {request.sellerDeclineReason && (
            <p>Rechazo del vendedor · {declineReasons[request.sellerDeclineReason]}</p>
          )}
          {request.alternativeResolution && (
            <p>Alternativa del vendedor · {alternatives[request.alternativeResolution]}</p>
          )}
          {request.escalationReason && <p>{events[request.escalationReason]}</p>}
          {request.supportDecision && <DecisionSummary value={request.supportDecision} />}
          {canAct && request.status === "support_review" && (
            <>
              <RefundAction
                label="Aprobar solicitud"
                onSubmit={(data) =>
                  decide({
                    publicId,
                    decision: { kind: "approve", reason: readChoice(data, approveReasons) },
                  })
                }
              >
                <Choice label="Motivo de aprobación" options={approveReasons} />
              </RefundAction>
              <RefundAction
                label="Denegar solicitud"
                onSubmit={(data) =>
                  decide({
                    publicId,
                    decision: { kind: "deny", reason: readChoice(data, denyReasons) },
                  })
                }
              >
                <Choice label="Motivo de denegación" options={denyReasons} />
              </RefundAction>
            </>
          )}
        </section>
      )}
      {refund && (
        <section className="panel stack">
          <h2 className="section-title">Reembolso · {refundStatus[refund.status]}</h2>
          <p>
            <Amount cents={refund.amountCents} /> {refund.currency}
          </p>
          {refund.requestId && <p>Vinculado a la solicitud de este pedido.</p>}
          {refund.followUp && <p className="font-semibold">{events[refund.followUp]}</p>}
          {refund.status === "awaiting_seller_action" &&
            typeof refund.sellerActionDueAt === "number" && (
              <p>Autorización antes del {dateTime(refund.sellerActionDueAt)}</p>
            )}
          {refund.receipt && <p>Enviado el {dateTime(refund.receipt.sentAt)}</p>}
          {typeof refund.receipt?.receivedAt === "number" && (
            <p>
              Recibido el {dateTime(refund.receipt.receivedAt)} · Confirmado por{" "}
              {refund.receipt.confirmedBy === "support" ? "Soporte" : "el comprador"}
            </p>
          )}
          {canAct && refund.status === "approved" && (
            <RefundAction
              label="Habilitar autorización del vendedor"
              confirm="Emitir instrucción de prueba"
              onSubmit={() => issue({ publicId })}
            />
          )}
          {canAct && refund.status === "processing" && (
            <RefundAction
              label="Registrar envío simulado"
              onSubmit={() => markSent({ publicId })}
            />
          )}
          {canAct &&
            refund.status === "sent" &&
            (receiptEvidence.length ? (
              <RefundAction
                label="Verificar recepción"
                onSubmit={(data) => {
                  const selected = receiptEvidence.find(
                    (item) => item.evidenceId === field(data, "choice"),
                  );

                  if (!selected) {
                    throw new ConvexError("Selecciona evidencia privada de recepción.");
                  }

                  return verify({ publicId, evidenceId: selected.evidenceId });
                }}
              >
                <Choice
                  label="Evidencia privada de recepción"
                  options={Object.fromEntries(
                    receiptEvidence.map((item) => [
                      item.evidenceId,
                      `${evidenceRole[item.role]} · ${dateTime(item.createdAt)} · ${item.evidenceId.slice(-6)}`,
                    ]),
                  )}
                />
              </RefundAction>
            ) : (
              <p>
                Para verificar la recepción, adjunta evidencia privada obtenida después del envío.
              </p>
            ))}
        </section>
      )}
      <section className="panel stack">
        <h2 className="section-title">Evidencia del caso</h2>
        {(["buyer", "seller"] as const).map((role) => {
          const requestedAt =
            role === "buyer" ? entry.buyerEvidenceRequestedAt : entry.sellerEvidenceRequestedAt;

          const label =
            role === "buyer"
              ? "Solicitar evidencia al comprador"
              : "Solicitar evidencia al vendedor";

          return typeof requestedAt === "number" ? (
            <p key={role}>
              {evidenceRole[role]} · Evidencia solicitada el {dateTime(requestedAt)}.
            </p>
          ) : canAct ? (
            <RefundAction
              key={role}
              label={label}
              onSubmit={() => requestEvidence({ publicId, from: role })}
            />
          ) : null;
        })}
        {canAct && (
          <EvidenceUpload
            publicId={publicId}
            label="Adjuntar evidencia privada de Soporte"
            visibility="private"
            asSupport
          />
        )}
        {request && (
          <div className="stack border-t pt-3">
            <h3 className="font-semibold">Solicitud del comprador</h3>
            <Originals files={request.evidence} />
            <EvidenceReview entry={entry} source={{ kind: "buyer_intake" }} />
          </div>
        )}
        {request?.sellerNote && (
          <div className="stack border-t pt-3">
            <h3 className="font-semibold">Nota del vendedor</h3>
            <EvidenceReview entry={entry} source={{ kind: "seller_note" }} />
          </div>
        )}
        {request?.sellerLinkNote && (
          <div className="stack border-t pt-3">
            <h3 className="font-semibold">Nota del reembolso vinculado</h3>
            <p className="whitespace-pre-wrap break-words">{request.sellerLinkNote}</p>
            <EvidenceReview entry={entry} source={{ kind: "seller_link_note" }} />
          </div>
        )}
        {entry.submissions.map((item) => (
          <div className="stack border-t pt-3" key={item.evidenceId}>
            <h3 className="text-sm font-semibold">
              {evidenceRole[item.role]} ·{" "}
              {item.visibility === "private" ? "Privada" : "Para revisión"} ·{" "}
              {dateTime(item.createdAt)} · {item.evidenceId.slice(-6)}
            </h3>
            <Originals files={item.files} />
            {item.visibility === "shareable" && (
              <EvidenceReview
                entry={entry}
                source={{ kind: "submission", evidenceId: item.evidenceId }}
              />
            )}
          </div>
        ))}
      </section>
      <section className="panel stack">
        <h2 className="section-title">Actividad del caso</h2>
        <Activity history={refundActivity(request, refund)} />
      </section>
    </>
  );
}

function Originals({ files }: { files: Array<{ url: string | null }> }) {
  return (
    <ul className="space-y-1">
      {files.map(({ url }, index) => (
        <li key={index} className="text-sm">
          {url ? (
            <a className="underline" href={url} rel="noreferrer" target="_blank">
              Abrir original {index + 1}
            </a>
          ) : (
            "Archivo no disponible"
          )}
        </li>
      ))}
    </ul>
  );
}

function EvidenceReview({ entry, source }: { entry: SupportCase; source: EvidenceSource }) {
  const release = useMutation(api.refunds.releaseEvidence);
  const releaseImage = useAction(api.refunds.releaseEvidenceWithImage);

  const review = entry.reviews.find(({ source: candidate }) =>
    source.kind === "submission"
      ? candidate.kind === "submission" && candidate.evidenceId === source.evidenceId
      : candidate.kind === source.kind,
  );

  const args = { publicId: entry.publicId, source };

  return (
    <>
      {review ? (
        <div className="space-y-1 text-sm">
          <p>
            {review.disposition === "released" ? "Compartida" : "Reservada para Soporte"} ·{" "}
            {dateTime(review.reviewedAt)}
          </p>
          {review.summary && <p className="whitespace-pre-wrap break-words">{review.summary}</p>}
          {review.imageUrl && (
            <a className="underline" href={review.imageUrl} target="_blank" rel="noreferrer">
              Ver copia redactada
            </a>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Pendiente de revisión</p>
      )}
      {entry.assignedToMe && (
        <>
          <RefundAction
            label="Publicar evidencia revisada"
            confirm="Compartir con ambas partes"
            onSubmit={async (data) => {
              const summary = field(data, "note");
              const [image] = await readFiles(data, ["image/png"], false);

              return image
                ? releaseImage({ ...args, summary, image: image.bytes })
                : release({ ...args, summary });
            }}
          >
            <Notes label="Resumen sin datos bancarios" />
            <Field
              name="files"
              type="file"
              accept="image/png"
              label="Copia redactada opcional"
              hint="Usa un PNG separado de hasta 1 MB, sin metadatos. Revisa que el resumen y la copia oculten los datos bancarios."
            />
          </RefundAction>
          {review?.disposition !== "withheld" && (
            <RefundAction
              label="Reservar para Soporte"
              onSubmit={() => release({ ...args, summary: null })}
            />
          )}
        </>
      )}
    </>
  );
}
