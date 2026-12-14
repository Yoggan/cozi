import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { buttonVariants } from "@cozi/ui/components/button";
import { useNavigate } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { Amount, Form } from "@/components/cozi";
import { shareLabels } from "@/components/split-request";
import { money } from "@/lib/cozi";
import { useDisplayTime, useLastQueryResult } from "@/lib/use-display-time";

export type ClosureProgress = NonNullable<
  FunctionReturnType<typeof api.requestSplit.getRequesterProgress>
>;

/**
 * Stop collecting a split Request, see it close, and start a corrected one for what is left.
 * Nothing here closes on a timer: it waits for the payments already in progress.
 */
export default function RequestClosure({ orderId }: { orderId: Id<"orders"> }) {
  const displayNow = useDisplayTime();

  const progress = useLastQueryResult(
    orderId,
    useQuery(api.requestSplit.getRequesterProgress, { orderId, displayNow }),
  );

  const stop = useMutation(api.requestClosure.stopCollecting);
  const replace = useMutation(api.requestClosure.createReplacement);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);
  const navigate = useNavigate();

  if (!progress) {
    return null;
  }

  return (
    <RequestClosurePanel
      progress={progress}
      onStop={async () => {
        await stop({ orderId });
      }}
      onRefresh={async () => {
        // Asks Pey about each payment still being confirmed; settlement closes the Request.
        await Promise.all(
          (progress.closure?.pendingPaymentIds ?? []).map((paymentId) =>
            refreshPayment({ paymentId }),
          ),
        );
      }}
      onReplace={async () => {
        const created = await replace({ orderId });

        await navigate({ to: "/order/$publicId", params: { publicId: created.publicId } });
      }}
    />
  );
}

export function RequestClosurePanel({
  progress,
  onStop,
  onRefresh,
  onReplace,
}: {
  progress: ClosureProgress;
  onStop: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onReplace: () => Promise<void>;
}) {
  const { closure, confirmedCount, groupSize, confirmedCents } = progress;
  const total = confirmedCents + progress.outstandingCents;

  if (!closure) {
    // Nothing to stop once every share is paid.
    if (confirmedCount >= groupSize) {
      return null;
    }

    return (
      <details className="panel">
        <summary className="cursor-pointer font-semibold">Dejar de cobrar</summary>
        <p className="mt-3 text-muted-foreground">
          Ya no se aceptarán nuevas partes ni pagos nuevos. Lo que ya se pagó se conserva. Si
          alguien ya está pagando, esperamos su confirmación antes de cerrar el cobro.
        </p>
        <Form
          className="mt-3"
          submit="Confirmar y dejar de cobrar"
          variant="destructive"
          fallback="No pudimos dejar de cobrar. Intenta de nuevo."
          onSubmit={onStop}
        />
      </details>
    );
  }

  const closed = closure.state === "closed";

  return (
    <section className="panel stack" role="status">
      <h2 className="section-title">{closed ? "Cobro cerrado" : "Cerrando el cobro"}</h2>
      <p>
        {confirmedCount} de {groupSize} partes pagadas · <Amount cents={confirmedCents} /> de{" "}
        <Amount cents={total} />
      </p>
      <ul className="divide-y">
        {progress.shares.map((share, index) => (
          <li key={index} className="list-row">
            <Amount cents={share.amountCents} />
            <span className="text-sm text-muted-foreground">{shareLabels[share.status]}</span>
          </li>
        ))}
      </ul>
      {closed ? (
        <>
          <p className="text-muted-foreground">
            Dejaste de cobrar. Los pagos confirmados y su historial se conservan en este cobro, y su
            enlace queda cerrado.
          </p>
          {closure.replacementPublicId ? (
            <a
              href={`/order/${closure.replacementPublicId}`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Ver el cobro nuevo
            </a>
          ) : (
            closure.remainingCents !== null &&
            closure.remainingCents > 0 && (
              <Form
                className="stack"
                submit={`Crear cobro nuevo por ${money(closure.remainingCents)}`}
                variant="secondary"
                fallback="No pudimos crear el cobro nuevo. Intenta de nuevo."
                onSubmit={onReplace}
              />
            )
          )}
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            Ya no se aceptan nuevas partes. Estamos confirmando{" "}
            {closure.pendingPaymentIds.length === 1
              ? "1 pago que ya estaba en proceso"
              : `${closure.pendingPaymentIds.length} pagos que ya estaban en proceso`}
            . Si se confirman cuentan en el total. Cuando ninguno pueda pagarse cerramos el cobro y
            podrás crear uno nuevo por lo que falte; no cerramos por tiempo.
          </p>
          <Form
            className="stack"
            submit="Revisar pagos pendientes"
            variant="secondary"
            fallback="No pudimos revisar los pagos. Intenta de nuevo."
            onSubmit={onRefresh}
          />
        </>
      )}
    </section>
  );
}
