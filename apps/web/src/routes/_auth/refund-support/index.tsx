import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { usePaginatedQuery } from "convex-helpers/react";
import { useState } from "react";

import { Empty, Loading, Page } from "@/components/cozi";
import { dateTime } from "@/lib/cozi";
import { events, refundStatus, requestStatus } from "../../../../../shared/refund-order";

export const Route = createFileRoute("/_auth/refund-support/")({ component: SupportQueuePage });

function SupportQueuePage() {
  const access = useQuery(api.refunds.getViewerAccess, {});

  return (
    <Page title="Casos de reembolso" wide>
      {access === undefined ? (
        <Loading />
      ) : access.canReview ? (
        <SupportQueue />
      ) : (
        <Empty>Casos no disponibles.</Empty>
      )}
    </Page>
  );
}

function SupportQueue() {
  const [open, setOpen] = useState(true);

  const { results, status, loadMore } = usePaginatedQuery(
    api.refunds.listSupportCases,
    { open },
    { initialNumItems: 20 },
  );

  return (
    <>
      <div className="flex gap-2" aria-label="Estado del caso">
        <Button
          variant={open ? "default" : "secondary"}
          aria-pressed={open}
          onClick={() => setOpen(true)}
        >
          Abiertos
        </Button>
        <Button
          variant={open ? "secondary" : "default"}
          aria-pressed={!open}
          onClick={() => setOpen(false)}
        >
          Cerrados
        </Button>
      </div>
      {status === "LoadingFirstPage" ? (
        <Loading />
      ) : (
        results.length === 0 && <Empty>No hay casos en esta página.</Empty>
      )}
      {results.length > 0 && (
        <ul className="panel divide-y py-0 sm:py-0">
          {results.map((entry) => (
            <li key={entry.caseId}>
              <Link
                to="/refund-support/$publicId"
                params={{ publicId: entry.publicId }}
                className="list-row flex-wrap"
              >
                <div className="min-w-0 space-y-1">
                  <p className="break-words font-semibold">Pedido {entry.publicId}</p>
                  {entry.requestStatus && (
                    <p className="text-sm">Solicitud · {requestStatus[entry.requestStatus]}</p>
                  )}
                  {entry.refund && (
                    <p className="text-sm">Reembolso · {refundStatus[entry.refund.status]}</p>
                  )}
                  {entry.escalationReason && (
                    <p className="text-sm text-muted-foreground">
                      {events[entry.escalationReason]}
                    </p>
                  )}
                  {entry.refund?.followUp && (
                    <p className="text-sm font-semibold">{events[entry.refund.followUp]}</p>
                  )}
                  {entry.evidencePendingReview && (
                    <p className="text-sm">Evidencia pendiente de revisión</p>
                  )}
                </div>
                <div className="space-y-1 text-sm text-muted-foreground">
                  <p>
                    {entry.assignedToMe
                      ? "Asignado a mí"
                      : entry.assignedReviewerId
                        ? "Asignado"
                        : "Sin asignar"}
                  </p>
                  <p>{dateTime(entry.createdAt)}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(status === "CanLoadMore" || status === "LoadingMore") && (
        <Button
          variant="secondary"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(20)}
        >
          {status === "LoadingMore" ? "Cargando…" : "Cargar más casos"}
        </Button>
      )}
    </>
  );
}
