import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  allocateEqual,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
} from "@cozi/backend/convex/lib/requestSplit";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import { Amount, Form } from "@/components/cozi";

const sizes = Array.from(
  { length: MAX_GROUP_SIZE - MIN_GROUP_SIZE + 1 },
  (_, i) => i + MIN_GROUP_SIZE,
);

/** Equal-share setup (preview the exact centavos first) and, once set, aggregate progress. */
export default function SplitRequest({
  orderId,
  totalCents,
  split,
}: {
  orderId: Id<"orders">;
  totalCents: number;
  split: boolean;
}) {
  const configure = useMutation(api.requestSplit.configureEqualSplit);
  const progress = useQuery(api.requestSplit.getRequesterProgress, split ? { orderId } : "skip");
  const [size, setSize] = useState(3);
  const preview = allocateEqual(totalCents, size);
  const locked = Boolean(progress && progress.shares.some((share) => share.status !== "available"));

  return (
    <section className="panel stack">
      <h2 className="section-title">Dividir en partes iguales</h2>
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
      {locked ? (
        <p className="text-sm text-muted-foreground">
          Alguien ya reservó una parte, así que las partes ya no se pueden cambiar.
        </p>
      ) : (
        <Form
          className="stack"
          submit={split ? "Cambiar las partes" : "Dividir y activar el enlace"}
          fallback="No pudimos dividir el cobro."
          onSubmit={async () => {
            await configure({ orderId, groupSize: size });
          }}
        >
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
              Cada parte debe ser de al menos $10 MXN.
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Cada quien elige su parte en el enlace. Puedes cambiarlas hasta que alguien reserve una.
            No pedimos nombres ni teléfonos.
          </p>
        </Form>
      )}
    </section>
  );
}

const shareLabels = {
  available: "Disponible",
  reserved: "Reservada",
  confirming: "Confirmando pago",
  paid: "Pagada",
} as const;
