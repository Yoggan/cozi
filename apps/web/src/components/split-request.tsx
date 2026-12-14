import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  allocateEqual,
  customSplitProblem,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  unassignedCents,
} from "@cozi/backend/convex/lib/requestSplit";
import { Button } from "@cozi/ui/components/button";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import { Amount, Form } from "@/components/cozi";
import { centsFromInput } from "../../../shared/amount";
import { useDisplayTime, useLastQueryResult } from "@/lib/use-display-time";

const sizes = Array.from(
  { length: MAX_GROUP_SIZE - MIN_GROUP_SIZE + 1 },
  (_, i) => i + MIN_GROUP_SIZE,
);

/**
 * Equal or exact custom share setup (preview the exact centavos first) and, once set,
 * aggregate progress. Terms can be corrected on the same link until the first claim.
 */
export default function SplitRequest({
  orderId,
  totalCents,
  split,
  readOnly,
}: {
  orderId: Id<"orders">;
  totalCents: number;
  split: boolean;
  readOnly: boolean;
}) {
  const configure = useMutation(api.requestSplit.configureEqualSplit);
  const configureCustom = useMutation(api.requestSplit.configureCustomSplit);
  const displayNow = useDisplayTime();

  const progress = useLastQueryResult(
    split ? orderId : null,
    useQuery(api.requestSplit.getRequesterProgress, split ? { orderId, displayNow } : "skip"),
  );

  const [mode, setMode] = useState<"equal" | "custom">("equal");
  const [size, setSize] = useState(3);
  const [typed, setTyped] = useState<Array<string>>(["", ""]);
  const [typedTotal, setTypedTotal] = useState<string>();
  const inputTotal = typedTotal ?? (totalCents / 100).toFixed(2);
  const newTotal = centsFromInput(inputTotal);
  const preview = newTotal === null ? null : allocateEqual(newTotal, size);
  const locked = progress?.hasClaim ?? false;

  // An empty or malformed box counts as nothing yet, so the remainder shown is what is still open.
  const custom = typed.map((value) => centsFromInput(value));
  const customAmounts = custom.filter((cents): cents is number => cents !== null);
  const complete = custom.every((cents) => cents !== null);
  const unassigned = unassignedCents(newTotal ?? 0, customAmounts);

  const problem =
    newTotal !== null && complete
      ? customSplitProblem(newTotal, customAmounts)
      : "Escribe cada monto";

  const totalField = (
    <label className="field">
      Total del cobro (MXN)
      <input
        className="field-control"
        inputMode="decimal"
        value={inputTotal}
        onChange={(event) => setTypedTotal(event.target.value)}
      />
    </label>
  );

  // Until progress loads we can't tell whether a split is locked. A stopped Request has its own
  // panel (RequestClosure).
  if (split && (!progress || progress.closure)) {
    return null;
  }

  return (
    <section className="panel stack">
      <h2 className="section-title">Dividir el cobro</h2>
      {progress && (
        <>
          <p>
            {progress.confirmedCount} de {progress.groupSize} partes pagadas ·{" "}
            <Amount cents={progress.confirmedCents} /> de <Amount cents={totalCents} />
          </p>
          <p className="text-sm text-muted-foreground">
            Faltan <Amount cents={progress.outstandingCents} />.
            {progress.reservedCount > 0 &&
              ` ${progress.reservedCount} ${progress.reservedCount === 1 ? "parte reservada" : "partes reservadas"} por pagar.`}
          </p>
          <ul className="divide-y">
            {progress.shares.map((share, index) => (
              <li key={index} className="list-row">
                <Amount cents={share.amountCents} />
                <span className="text-sm text-muted-foreground">{shareLabels[share.status]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {readOnly ? null : locked ? (
        <p className="text-sm text-muted-foreground">
          Alguien ya reservó una parte. El total y las partes ya no se pueden cambiar.
        </p>
      ) : (
        <>
          <div className="flex gap-2" role="group" aria-label="Tipo de división">
            <Button
              type="button"
              variant={mode === "equal" ? "default" : "secondary"}
              aria-pressed={mode === "equal"}
              onClick={() => setMode("equal")}
            >
              Partes iguales
            </Button>
            <Button
              type="button"
              variant={mode === "custom" ? "default" : "secondary"}
              aria-pressed={mode === "custom"}
              onClick={() => setMode("custom")}
            >
              Montos exactos
            </Button>
          </div>
          {mode === "equal" ? (
            <Form
              className="stack"
              submit={split ? "Guardar cambios" : "Dividir y activar el enlace"}
              submitDisabled={!preview}
              fallback="No pudimos dividir el cobro."
              onSubmit={async () => {
                if (newTotal === null) {
                  return;
                }

                await configure({ orderId, groupSize: size, totalCents: newTotal });
                setTypedTotal(undefined);
              }}
            >
              {totalField}
              <label className="field">
                Personas
                <select
                  className="field-control"
                  value={size}
                  onChange={(event) => setSize(Number(event.target.value))}
                >
                  {sizes.map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </label>
              {preview ? (
                <ul className="text-sm" aria-label="Partes">
                  {preview.map((cents, index) => (
                    <li key={index}>
                      Parte {index + 1}: <Amount cents={cents} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {newTotal === null
                    ? "Escribe el total con hasta dos decimales."
                    : "Cada parte debe ser de al menos $10 MXN."}
                </p>
              )}
              <Hint />
            </Form>
          ) : (
            <Form
              className="stack"
              submit={split ? "Guardar cambios" : "Dividir y activar el enlace"}
              submitDisabled={problem !== null}
              fallback="No pudimos dividir el cobro."
              onSubmit={async () => {
                if (newTotal === null) {
                  return;
                }

                await configureCustom({
                  orderId,
                  amountsCents: customAmounts,
                  totalCents: newTotal,
                });
                setTypedTotal(undefined);
              }}
            >
              {totalField}
              {typed.map((value, index) => (
                <div key={index} className="flex items-end gap-2">
                  <label className="field grow">
                    Parte {index + 1} (MXN)
                    <input
                      className="field-control"
                      inputMode="decimal"
                      value={value}
                      onChange={(event) =>
                        setTyped(typed.map((old, at) => (at === index ? event.target.value : old)))
                      }
                    />
                  </label>
                  {typed.length > MIN_GROUP_SIZE && (
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Quitar parte ${index + 1}`}
                      onClick={() => setTyped(typed.filter((_, at) => at !== index))}
                    >
                      Quitar
                    </Button>
                  )}
                </div>
              ))}
              {typed.length < MAX_GROUP_SIZE && (
                <Button type="button" variant="ghost" onClick={() => setTyped([...typed, ""])}>
                  Agregar parte
                </Button>
              )}
              <p role="status" className="text-sm">
                {newTotal === null ? (
                  "Escribe el total con hasta dos decimales."
                ) : unassigned === 0 ? (
                  "Todo el monto está asignado."
                ) : unassigned > 0 ? (
                  <>
                    Falta asignar <Amount cents={unassigned} /> de <Amount cents={newTotal} />.
                  </>
                ) : (
                  <>
                    Te pasaste por <Amount cents={-unassigned} />.
                  </>
                )}
              </p>
              {problem && newTotal !== null && complete && unassigned === 0 && (
                <p role="status" className="text-sm text-muted-foreground">
                  {problem}
                </p>
              )}
              <Hint />
            </Form>
          )}
        </>
      )}
    </section>
  );
}

function Hint() {
  return (
    <p className="text-sm text-muted-foreground">
      Cada quien elige su parte en el enlace. Puedes cambiar el total y las partes hasta que alguien
      reserve una. No pedimos nombres ni teléfonos.
    </p>
  );
}

export const shareLabels = {
  available: "Disponible",
  reserved: "Reservada",
  confirming: "Confirmando pago",
  paid: "Pagada",
  closed: "Sin cobrar",
} as const;
