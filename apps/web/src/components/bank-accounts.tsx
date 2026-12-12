import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { CaretDownIcon } from "@phosphor-icons/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";

import { Empty, Field, Form, Loading, field } from "@/components/cozi";
import { SecurityCodeDialog } from "@/components/security-code-dialog";
import { dateTime } from "@/lib/cozi";

import { bankStatus, receivingAccountLabel } from "../../../shared/transfer-guidance";

type Pending =
  | { kind: "link"; accountNumber: string; holderName: string }
  | { kind: "activate"; bankAccountId: Id<"bankAccounts">; masked: string };

export default function BankAccounts({ businessId }: { businessId?: Id<"businesses"> }) {
  const personal = useQuery(api.users.listBankAccounts, businessId ? "skip" : {});
  const business = useQuery(api.businesses.listBankAccounts, businessId ? { businessId } : "skip");
  const accounts = businessId ? business : personal;
  const linkBankAccount = useAction(api.pey.actions.linkBankAccount);
  const refreshBankAccount = useAction(api.pey.actions.refreshBankAccount);
  const setActiveBankAccount = useMutation(api.users.setActiveBankAccount);
  const [accountType, setAccountType] = useState<"clabe" | "card">("clabe");
  const [formVersion, setFormVersion] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const clabe = accountType === "clabe";

  return (
    <section className="stack">
      {accounts && accounts.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {accounts.some((account) => account.isActive)
            ? "Tus cobros se depositan en tu cuenta activa."
            : accounts.some((account) => account.status === "pending")
              ? "Tendrás una cuenta activa en cuanto Banxico verifique tu cuenta."
              : "Vincula una cuenta para recibir tus cobros."}
        </p>
      )}
      {!accounts ? (
        <Loading />
      ) : accounts.length === 0 ? (
        <Empty>Todavía no has vinculado una cuenta bancaria.</Empty>
      ) : (
        <ul className="stack">
          {accounts.map((account) => (
            <li
              key={account._id}
              className={`panel space-y-3 ${account.isActive ? "ring-2 ring-success" : ""}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  <p className="font-bold tabular-nums">
                    {account.institution ?? (account.accountType === "clabe" ? "CLABE" : "Tarjeta")}{" "}
                    {account.accountNumberMasked}
                  </p>
                  <p className="text-sm text-muted-foreground">{account.holderName}</p>
                </div>
                <p
                  className={
                    account.isActive ? "font-semibold text-success" : "text-muted-foreground"
                  }
                >
                  {receivingAccountLabel(account)}
                </p>
              </div>
              {account.isActive && (
                <p className="text-sm font-semibold text-success">Aquí recibes tus pagos</p>
              )}
              {account.canActivate && (
                <Form
                  className="max-w-xs"
                  submit="Usar como cuenta activa"
                  variant="secondary"
                  fallback="No pudimos cambiar tu cuenta activa."
                  onSubmit={async () => {
                    setPending({
                      kind: "activate",
                      bankAccountId: account._id,
                      masked: account.accountNumberMasked,
                    });
                  }}
                />
              )}
              {account.status === "pending" && (
                <p className="text-sm text-muted-foreground">
                  Banxico suele validar tu cuenta en 1 a 5 días hábiles.
                </p>
              )}
              {account.errorMessage && (
                <p className="text-sm text-destructive">{account.errorMessage}</p>
              )}
              {account.lastCheckedAt && (
                <p className="text-sm text-muted-foreground">
                  Última consulta · {dateTime(account.lastCheckedAt)}
                </p>
              )}
              {account.status === "pending" && (
                <Form
                  className="max-w-xs"
                  submit="Actualizar estado"
                  variant="secondary"
                  fallback="No pudimos consultar el estado de tu cuenta."
                  onSubmit={async () => {
                    const result = await refreshBankAccount({ bankAccountId: account._id });
                    toast.info(bankStatus[result.status]);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <Form
        key={formVersion}
        id={businessId ? "vincular-cuenta" : undefined}
        submit="Vincular cuenta"
        fallback="No pudimos vincular tu cuenta. Revisa los datos e intenta de nuevo."
        onSubmit={async (data) => {
          setPending({
            kind: "link",
            accountNumber: field(data, "accountNumber"),
            holderName: field(data, "holderName"),
          });
        }}
      >
        <label className="field">
          Tipo de cuenta
          <span className="relative block">
            <select
              className="field-control appearance-none pe-11 forced-colors:appearance-auto"
              value={accountType}
              onChange={(event) => setAccountType(event.target.value === "card" ? "card" : "clabe")}
            >
              <option value="clabe">CLABE</option>
              <option value="card">Tarjeta de débito</option>
            </select>
            <CaretDownIcon
              aria-hidden="true"
              className="pointer-events-none absolute end-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground forced-colors:hidden"
            />
          </span>
        </label>
        <Field
          key={accountType}
          name="accountNumber"
          required
          label={clabe ? "CLABE de 18 dígitos" : "Número de tarjeta de débito"}
          announceHint
          hint={
            clabe
              ? "Escribe los 18 dígitos seguidos, sin espacios."
              : "Escribe de 15 a 19 dígitos, sin espacios."
          }
          inputMode="numeric"
          autoComplete="off"
          pattern={clabe ? "[0-9]{18}" : "[0-9]{15,19}"}
          maxLength={clabe ? 18 : 19}
        />
        <Field
          name="holderName"
          label="Nombre de la persona titular"
          autoComplete="name"
          required
        />
      </Form>
      <SecurityCodeDialog
        open={pending !== null}
        mode="confirm"
        onClose={() => setPending(null)}
        onVerified={async () => {
          if (!pending) {
            return;
          }

          if (pending.kind === "activate") {
            await setActiveBankAccount({ bankAccountId: pending.bankAccountId });
            toast.success(`Tus nuevos cobros llegarán a ${pending.masked}`);

            return;
          }

          const result = await linkBankAccount({
            accountType,
            accountNumber: pending.accountNumber,
            holderName: pending.holderName,
            businessId,
            setDefault: true,
          });

          setFormVersion((version) => version + 1);
          toast.info(
            result.status === "verified"
              ? "Tu cuenta está activa"
              : `Cuenta vinculada · ${bankStatus[result.status]}`,
          );
        }}
      />
    </section>
  );
}
