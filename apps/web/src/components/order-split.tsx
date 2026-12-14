import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  MIN_SHARE_CENTS,
  reimbursementAllocation,
} from "@cozi/backend/convex/lib/equalShares";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { toast } from "sonner";

import { Amount, Field, Form, Loading, field } from "@/components/cozi";
import { buyerOrderLabels } from "../../../shared/business-orders";
import { receivingAccountGuidance, splitConstraints } from "../../../shared/transfer-guidance";
import { bankAccountState } from "@/lib/bank-accounts";
import { money } from "@/lib/cozi";
import { centsFromInput } from "../../../shared/amount";
import { useProfile } from "@/lib/profile";
import { useDisplayTime, useLastQueryResult } from "@/lib/use-display-time";

const groupSizes = Array.from(
  { length: MAX_GROUP_SIZE - MIN_GROUP_SIZE + 1 },
  (_, index) => MIN_GROUP_SIZE + index,
);

export default function OrderSplit({
  orderId,
  splitId,
  canSplit,
  totalCents,
}: {
  orderId: Id<"orders">;
  splitId: Id<"billSplits"> | null;
  canSplit: boolean;
  totalCents: number;
}) {
  const profile = useProfile();

  const bankAccounts = useQuery(
    api.users.listBankAccounts,
    canSplit && !profile.hasReceivingAccount && profile.hasPendingBankAccount ? {} : "skip",
  );

  const account = receivingAccountGuidance(
    profile.hasPendingBankAccount,
    bankAccounts?.some((bank) => bankAccountState(bank).canCheck),
  );

  const displayNow = useDisplayTime();
  const [shareByLink, setShareByLink] = useState<boolean | null>(null);

  const source = useQuery(
    api.splits.getBySourceOrder,
    canSplit ? { sourceOrderId: orderId } : "skip",
  );

  const share = useQuery(api.splits.getById, splitId ? { billSplitId: splitId } : "skip");

  const sharedResult = useLastQueryResult(
    canSplit ? orderId : null,
    useQuery(
      api.splits.getSharedForOrder,
      canSplit ? { sourceOrderId: orderId, displayNow } : "skip",
    ),
  );

  const shared = sharedResult?.split;
  const guestPaymentsAvailable = sharedResult?.guestPaymentsAvailable === true;
  // Without link collection the link tab is a dead end, so start on contacts until it is picked.
  const showLinkForm = shareByLink ?? guestPaymentsAvailable;
  const cancel = useMutation(api.splits.cancel);
  const split = splitId ? share : source;

  if (!canSplit && !splitId) {
    return null;
  }

  return (
    <section className="panel stack">
      <h2 className="section-title">Dividir cuenta</h2>
      {split === undefined || (canSplit && sharedResult === undefined) ? (
        <Loading />
      ) : shared ? (
        <>
          <p>
            {shared.confirmedCount} de {shared.guestCount} partes pagadas ·{" "}
            <Amount cents={shared.confirmedCents} /> de <Amount cents={shared.requestedCents} />
          </p>
          <p className="text-muted-foreground">
            Tu parte: <Amount cents={shared.payerShareCents} />
          </p>
          {shared.canShare && !guestPaymentsAvailable && (
            <p className="text-muted-foreground">
              Los pagos por enlace están pendientes de la verificación de celular.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {shared.canShare && guestPaymentsAvailable && (
              <a
                className={buttonVariants()}
                href={`https://wa.me/?text=${encodeURIComponent(`Paga tu parte de la cuenta en Cozi: ${window.location.origin}/cobro/${shared.publicId}`)}`}
                target="_blank"
                rel="noreferrer"
              >
                Compartir por WhatsApp
              </a>
            )}
            <Link
              to="/order/$publicId"
              params={{ publicId: shared.publicId }}
              className={buttonVariants({ variant: "secondary" })}
            >
              Ver cobro
            </Link>
          </div>
        </>
      ) : split && split.status !== "cancelled" ? (
        <>
          <p className="text-sm text-muted-foreground">
            {split.paidParticipantCount} de {split.participantCount} partes pagadas ·{" "}
            <Amount cents={split.collectedCents} /> de <Amount cents={split.requestedTotalCents} />
          </p>
          {split.note && <p>{split.note}</p>}
          <ul className="divide-y">
            {split.shares.map((item) => (
              <li key={item.orderId} className="list-row">
                <div className="min-w-0">
                  <p className="break-words">
                    {item.handle ? `@${item.handle}` : item.displayName}
                  </p>
                  <p className="text-sm text-muted-foreground">{buyerOrderLabels[item.status]}</p>
                </div>
                {split.creator.userId === profile._id || item.buyerId === profile._id ? (
                  <Link
                    to="/order/$publicId"
                    params={{ publicId: item.publicId }}
                    className="shrink-0 underline underline-offset-4"
                  >
                    <Amount cents={item.amountCents} />
                  </Link>
                ) : (
                  <Amount cents={item.amountCents} className="shrink-0" />
                )}
              </li>
            ))}
          </ul>
          {(split.status === "open" || split.status === "partially_paid") &&
            split.creator.userId === profile._id && (
              <details>
                <summary className="cursor-pointer py-2 text-sm font-semibold">
                  Cancelar división
                </summary>
                <Form
                  className="stack"
                  submit="Confirmar cancelación"
                  variant="destructive"
                  onSubmit={async () => {
                    await cancel({ billSplitId: split.billSplitId });
                    toast.success("División cancelada");
                  }}
                >
                  <p className="text-sm text-muted-foreground">
                    Esto cierra los cobros pendientes de la división.
                  </p>
                </Form>
              </details>
            )}
        </>
      ) : canSplit ? (
        profile.hasReceivingAccount ? (
          <>
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Cómo compartir la división"
            >
              <Button
                type="button"
                variant={showLinkForm ? "default" : "secondary"}
                aria-pressed={showLinkForm}
                onClick={() => setShareByLink(true)}
              >
                Por enlace
              </Button>
              <Button
                type="button"
                variant={showLinkForm ? "secondary" : "default"}
                aria-pressed={!showLinkForm}
                onClick={() => setShareByLink(false)}
              >
                Contactos Cozi
              </Button>
            </div>
            {showLinkForm ? (
              <SharedSplitForm
                orderId={orderId}
                totalCents={totalCents}
                guestPaymentsAvailable={guestPaymentsAvailable}
              />
            ) : (
              <SplitForm orderId={orderId} />
            )}
          </>
        ) : (
          <Link to="/accounts" className="underline underline-offset-4">
            {account.title}. {account.detail}
          </Link>
        )
      ) : (
        <p className="text-muted-foreground">Esta división ya no está disponible.</p>
      )}
    </section>
  );
}

function SharedSplitForm({
  orderId,
  totalCents,
  guestPaymentsAvailable,
}: {
  orderId: Id<"orders">;
  totalCents: number;
  guestPaymentsAvailable: boolean;
}) {
  const create = useMutation(api.splits.createSharedForOrder);
  const [groupSize, setGroupSize] = useState(3);
  const allocation = reimbursementAllocation(totalCents, groupSize);

  return (
    <Form
      className="stack"
      submit="Crear enlace"
      submitDisabled={!allocation || !guestPaymentsAvailable}
      onSubmit={async () => {
        await create({ sourceOrderId: orderId, groupSize });
      }}
    >
      <label className="field">
        ¿Cuántas personas, incluyéndote?
        <select
          className="field-control"
          value={groupSize}
          onChange={(event) => setGroupSize(Number(event.target.value))}
        >
          {groupSizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
      {allocation ? (
        <p role="status">
          Tu parte: <Amount cents={allocation.payerShareCents} />. Cada invitado paga{" "}
          <Amount cents={allocation.guestShareCents} />. A cobrar:{" "}
          <Amount cents={allocation.requestedCents} />.
        </p>
      ) : (
        <p role="status">Cada parte debe ser de al menos {money(MIN_SHARE_CENTS)} MXN.</p>
      )}
      {!guestPaymentsAvailable && (
        <p className="text-muted-foreground">
          Los pagos por enlace están pendientes de la verificación de celular.
        </p>
      )}
    </Form>
  );
}

function SplitForm({ orderId }: { orderId: Id<"orders"> }) {
  const create = useMutation(api.splits.createForOrder);
  const [custom, setCustom] = useState(false);
  const [participants, setParticipants] = useState([1]);
  const [nextParticipant, setNextParticipant] = useState(2);

  return (
    <Form
      className="stack"
      submit="Crear división"
      onSubmit={async (data) => {
        await create({
          sourceOrderId: orderId,
          mode: custom ? "custom" : "equal",
          includeCreator: custom ? undefined : data.has("includeCreator"),
          participants: participants.map((participant) => {
            const amountCents = custom
              ? centsFromInput(field(data, `amount-${participant}`))
              : undefined;

            if (custom && !amountCents) {
              throw new ConvexError("Escribe un monto válido para cada persona.");
            }

            return {
              handle: field(data, `handle-${participant}`),
              amountCents: amountCents ?? undefined,
            };
          }),
          note: field(data, "note") || undefined,
        });
        toast.success("División creada");
      }}
    >
      <label className="field">
        Reparto
        <select
          className="field-control"
          value={custom ? "custom" : "equal"}
          onChange={(event) => setCustom(event.target.value === "custom")}
        >
          <option value="equal">En partes iguales</option>
          <option value="custom">Monto por persona</option>
        </select>
      </label>
      {!custom && (
        <label className="flex min-h-11 items-center justify-between gap-4">
          <span>Incluir mi parte</span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            name="includeCreator"
            defaultChecked
          />
        </label>
      )}
      <p className="text-sm tabular-nums text-muted-foreground">
        {splitConstraints(money(MIN_SHARE_CENTS))}
      </p>
      {participants.map((participant, index) => (
        <div key={participant} className="stack rounded-md border p-3">
          <Field
            name={`handle-${participant}`}
            label={`@handle de la persona ${index + 1}`}
            required
            maxLength={21}
            autoCapitalize="none"
            autoCorrect="off"
          />
          {custom && (
            <Field
              name={`amount-${participant}`}
              label={`Monto de la persona ${index + 1} en MXN`}
              required
              inputMode="decimal"
              className="tabular-nums"
            />
          )}
          {participants.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setParticipants((previous) => previous.filter((id) => id !== participant))
              }
            >
              Quitar persona {index + 1}
            </Button>
          )}
        </div>
      ))}
      {participants.length < 20 && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setParticipants((previous) => [...previous, nextParticipant]);
            setNextParticipant((previous) => previous + 1);
          }}
        >
          Agregar persona
        </Button>
      )}
      <Field name="note" label="Concepto (opcional)" maxLength={140} />
    </Form>
  );
}
