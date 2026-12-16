import { api } from "@cozi/backend/convex/_generated/api";
import { DEFAULT_EXPIRY_MINUTES, expiryOptions } from "@cozi/backend/convex/lib/expiry";
import { HANDLE_PATTERN, normalizeHandle } from "@cozi/backend/convex/lib/identifiers";
import { MIN_P2P_AMOUNT_CENTS, p2pAmountProblem } from "@cozi/backend/convex/lib/p2pAmount";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { CheckCircleIcon } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import { Empty, Field, Form, Page, field } from "@/components/cozi";
import { contactLabel } from "../../../shared/identity";
import { amountGuidance, receivingAccountGuidance } from "../../../shared/transfer-guidance";
import { bankAccountState } from "@/lib/bank-accounts";
import { money } from "@/lib/cozi";
import { useProfile } from "@/lib/profile";
import { INVALID_AMOUNT, centsFromInput } from "../../../shared/amount";

type PaymentSearch = { handle?: string };

export function paymentSearch(search: { handle?: unknown }): PaymentSearch {
  return { handle: typeof search.handle === "string" ? normalizeHandle(search.handle) : undefined };
}

export function TransferAmountField({
  kind,
  minimumCents,
  value,
  onChange,
  problem,
}: {
  kind: "request" | "send";
  minimumCents?: number;
  value: string;
  onChange: (value: string) => void;
  /** A limit the guidance doesn't cover, such as the maximum. */
  problem?: string | null;
}) {
  const guidance =
    minimumCents === undefined
      ? null
      : amountGuidance({ kind, input: value, cents: centsFromInput(value), minimumCents }, money);

  return (
    <Field
      name="amount"
      label="Monto en MXN"
      inputMode="decimal"
      placeholder="0.00"
      className="h-16 text-3xl font-bold tabular-nums"
      required
      value={value}
      onChange={(event) => onChange(event.target.value)}
      hint={guidance?.invalid ? guidance.text : (problem ?? guidance?.text)}
      announceHint
      aria-invalid={Boolean(guidance?.invalid || problem)}
    />
  );
}

export default function TransferForm({
  request,
  initialHandle,
}: {
  request: boolean;
  initialHandle?: string;
}) {
  const profile = useProfile();

  const bankAccounts = useQuery(
    api.users.listBankAccounts,
    request && !profile.hasReceivingAccount && profile.hasPendingBankAccount ? {} : "skip",
  );

  const account = receivingAccountGuidance(
    profile.hasPendingBankAccount,
    bankAccounts?.some((bank) => bankAccountState(bank).canCheck),
  );

  const [completed, setCompleted] = useState<{ amountCents: number; handle: string } | null>(null);
  const navigate = useNavigate();
  const createTransfer = useMutation(api.p2p.createTransfer);
  const createRequest = useMutation(api.p2p.createRequest);
  const contacts = useQuery(api.contacts.suggestions);
  const [handle, setHandle] = useState(initialHandle ?? "");
  const [amountText, setAmountText] = useState("");
  const cleanHandle = normalizeHandle(handle);

  const recipient = useQuery(
    api.users.findByHandle,
    !request && HANDLE_PATTERN.test(cleanHandle) ? { handle: cleanHandle } : "skip",
  );

  const canSendToRecipient = recipient?.canReceive === true && !recipient.isSelf;
  const amountCents = centsFromInput(amountText);
  let amountError: string | null = null;

  if (amountCents !== null) {
    amountError = p2pAmountProblem(amountCents, recipient?.sendMinimumCents);
  } else if (amountText.trim()) {
    amountError = INVALID_AMOUNT;
  }

  const suggestions = [...(contacts?.saved ?? []), ...(contacts?.recent ?? [])]
    .filter((contact) => (request ? contact.canRequest : contact.canSend))
    .filter((contact) => {
      const name = contact.nickname ?? contact.displayName;

      return (
        contact.handle !== cleanHandle &&
        (contact.handle.includes(cleanHandle) ||
          name.toLocaleLowerCase("es-MX").includes(cleanHandle))
      );
    })
    .slice(0, 4);

  let recipientHint = request
    ? "Déjalo vacío si vas a compartir un enlace."
    : "Puedes escribir un @handle o elegirlo de tus contactos.";

  if (recipient === null) {
    recipientHint = "No encontramos ese @handle.";
  }

  if (recipient?.isSelf) {
    recipientHint = "Escribe el @handle de otra persona.";
  }

  if (recipient && !recipient.isSelf) {
    recipientHint = recipient.canReceive
      ? `Para ${recipient.displayName}`
      : `${recipient.displayName} aún no puede recibir pagos.`;
  }

  if (completed) {
    return (
      <main id="contenido" className="page-narrow">
        <div
          role="status"
          className="flex flex-col items-center gap-3 py-16 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 duration-300"
        >
          <CheckCircleIcon size={64} weight="fill" className="text-primary" />
          <h1 className="page-title">Listo</h1>
          <strong className="text-4xl tabular-nums">{money(completed.amountCents)}</strong>
          <p className="text-muted-foreground">Para @{completed.handle}</p>
        </div>
        <Link className={buttonVariants()} to="/dashboard">
          Volver al inicio
        </Link>
      </main>
    );
  }

  return (
    <Page
      title={request ? "Cobrar" : "Enviar"}
      subtitle={request ? "Crea un cobro y compártelo." : "Manda dinero a alguien en Cozi."}
    >
      {request && !profile.hasReceivingAccount ? (
        <>
          <Empty>
            <strong>{account.title}.</strong> {account.detail}
          </Empty>
          <Link to="/accounts" className={buttonVariants()}>
            Ver cuenta bancaria
          </Link>
        </>
      ) : (
        <Form
          submit={request ? "Crear cobro" : "Continuar al pago"}
          submitDisabled={
            amountCents === null || amountError !== null || (!request && !canSendToRecipient)
          }
          fallback="No pudimos preparar el pago. Intenta de nuevo."
          onSubmit={async (data) => {
            if (amountCents === null) {
              return;
            }

            const note = field(data, "note") || undefined;

            const order = request
              ? await createRequest({
                  payerHandle: cleanHandle || undefined,
                  amountCents,
                  note,
                  expiresInMinutes: Number(field(data, "expires")),
                })
              : await createTransfer({ recipientHandle: cleanHandle, amountCents, note });

            if (order.publicId === undefined) {
              setCompleted({ amountCents: order.amountCents, handle: cleanHandle });

              return;
            }

            await navigate({
              to: "/order/$publicId",
              params: { publicId: order.publicId },
              replace: true,
            });
          }}
        >
          <TransferAmountField
            kind={request ? "request" : "send"}
            minimumCents={
              request
                ? MIN_P2P_AMOUNT_CENTS
                : recipient?.canReceive && !recipient.isSelf
                  ? recipient.sendMinimumCents
                  : undefined
            }
            value={amountText}
            onChange={setAmountText}
            problem={amountError}
          />
          <Field
            name="handle"
            label={request ? "@handle de quien paga (opcional)" : "@handle de quien recibe"}
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            required={!request}
            maxLength={21}
            autoCapitalize="none"
            autoCorrect="off"
            announceHint
            hint={recipientHint}
            aria-invalid={recipient !== undefined && !canSendToRecipient}
          />
          {suggestions.length > 0 && (
            <ul
              aria-label="Sugerencias de tu agenda y actividad reciente"
              className="flex flex-wrap gap-2"
            >
              {suggestions.map((contact) => (
                <li key={contact.handle}>
                  <Button
                    type="button"
                    aria-label={`Usar ${contactLabel(contact)}`}
                    variant="secondary"
                    size="sm"
                    onClick={() => setHandle(`@${contact.handle}`)}
                  >
                    @{contact.handle}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Field name="note" label="Concepto (opcional)" maxLength={140} />
          {request && (
            <label className="field">
              Vigencia desde que creas el cobro
              <select
                name="expires"
                defaultValue={DEFAULT_EXPIRY_MINUTES}
                className="field-control"
              >
                {expiryOptions.map(({ minutes, label }) => (
                  <option key={minutes} value={minutes}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </Form>
      )}
    </Page>
  );
}
