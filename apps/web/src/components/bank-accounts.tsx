import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { Button } from "@cozi/ui/components/button";
import { useAction, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";

import BankOwnership from "@/components/bank-ownership";
import type { OwnershipTarget } from "@/components/bank-ownership";
import { Empty, Field, Form, Loading, field } from "@/components/cozi";
import { SecurityCodeDialog } from "@/components/security-code-dialog";
import { bankAccountState } from "@/lib/bank-accounts";
import { dateTime } from "@/lib/cozi";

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
  const [formVersion, setFormVersion] = useState(0);
  const [target, setTarget] = useState<OwnershipTarget | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const formId = businessId ? "vincular-cuenta-negocio" : "vincular-cuenta";

  function resetLinkForm() {
    setFormVersion((version) => version + 1);
    window.setTimeout(() => {
      const form = document.getElementById(formId);
      form?.scrollIntoView({ behavior: "smooth", block: "center" });
      form?.querySelector<HTMLInputElement>("input")?.focus();
    });
  }

  const targetAccount = accounts?.find((account) => account._id === target?.bankAccountId);

  return (
    <section className="stack">
      {target && (
        <BankOwnership
          key={target.bankAccountId}
          target={target}
          account={targetAccount}
          ownership={targetAccount?.ownership ?? target.check?.ownership ?? null}
          onClose={() => {
            setTarget(null);

            if (targetAccount?.ownership === "pending") {
              toast.info("Puedes comprobarla después desde tu cuenta.");
            }
          }}
          onRecapture={() => {
            setTarget(null);
            resetLinkForm();
          }}
        />
      )}
      {accounts && accounts.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {accounts.some((account) => account.isActive)
            ? "Tus cobros se depositan en tu cuenta activa."
            : accounts.some((account) => account.status === "pending")
              ? "Tendrás una cuenta activa cuando Banxico la active y la compruebes con el pago de $0.01."
              : accounts.some((account) => account.ownership === "pending")
                ? "Comprueba tu cuenta para empezar a recibir pagos."
                : "Vincula una cuenta para recibir tus cobros."}
        </p>
      )}
      {!accounts ? (
        <Loading />
      ) : accounts.length === 0 ? (
        <Empty>Todavía no has vinculado una cuenta bancaria.</Empty>
      ) : (
        <ul className="stack">
          {accounts.map((account) => {
            const state = bankAccountState(account);

            return (
              <li
                key={account._id}
                className={`panel space-y-3 ${account.isActive ? "ring-2 ring-success" : ""}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 break-words">
                    <p className="font-bold tabular-nums">
                      {account.institution ??
                        (account.accountType === "clabe" ? "CLABE" : "Tarjeta")}{" "}
                      {account.accountNumberMasked}
                    </p>
                    <p className="text-sm text-muted-foreground">{account.holderName}</p>
                  </div>
                  <p
                    className={
                      account.isActive ? "font-semibold text-success" : "text-muted-foreground"
                    }
                  >
                    {state.label}
                  </p>
                </div>
                {account.isActive && (
                  <p className="text-sm font-semibold text-success">Aquí recibes tus pagos</p>
                )}
                {state.detail && <p className="text-sm text-muted-foreground">{state.detail}</p>}
                {account.ownership === "pending" && account.ownershipLastMismatch && (
                  <p className="text-sm text-muted-foreground">
                    {3 - account.ownershipAttempts === 1
                      ? "Te queda 1 intento de 3."
                      : `Te quedan ${3 - account.ownershipAttempts} intentos de 3.`}
                  </p>
                )}
                {state.canCheck && (
                  <Button
                    aria-label={`Comprobar cuenta ${account.accountNumberMasked}`}
                    onClick={() =>
                      setTarget({
                        bankAccountId: account._id,
                        masked: account.accountNumberMasked,
                        check: account.ownershipCheck ?? null,
                        canCheck: true,
                      })
                    }
                  >
                    Comprobar
                  </Button>
                )}
                {state.canRecapture && (
                  <Button
                    variant="secondary"
                    aria-label={`Capturar otra cuenta en lugar de ${account.accountNumberMasked}`}
                    onClick={resetLinkForm}
                  >
                    Capturar otra cuenta
                  </Button>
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
                {state.canRefresh && (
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
                {state.canRefresh && (
                  <Form
                    className="max-w-xs"
                    submit="Actualizar estado"
                    variant="secondary"
                    fallback="No pudimos consultar el estado de tu cuenta."
                    onSubmit={async () => {
                      const result = await refreshBankAccount({ bankAccountId: account._id });
                      toast.info(bankAccountState({ ...account, status: result.status }).label);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Form
        key={formVersion}
        id={formId}
        submit="Vincular cuenta"
        fallback="No pudimos vincular tu cuenta. Revisa los datos e intenta de nuevo."
        onSubmit={async (data) => {
          // El código SMS confirma antes de guardar en Pey; al verificarlo sigue la comprobación.
          setPending({
            kind: "link",
            accountNumber: field(data, "accountNumber").replaceAll(/[\s-]/g, ""),
            holderName: field(data, "holderName"),
          });
        }}
      >
        <p className="text-sm font-normal text-muted-foreground">
          Por ahora solo puedes vincular una CLABE. Las tarjetas que ya tengas siguen funcionando.
        </p>
        <Field
          name="accountNumber"
          required
          label="CLABE de 18 dígitos"
          announceHint
          hint="Escribe los 18 dígitos seguidos, sin espacios."
          inputMode="numeric"
          autoComplete="off"
          pattern="[0-9]{18}"
          maxLength={18}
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

          const digits = pending.accountNumber;

          const result = await linkBankAccount({
            accountType: "clabe",
            accountNumber: digits,
            holderName: pending.holderName,
            businessId,
            setDefault: true,
          });

          setFormVersion((version) => version + 1);

          if (result.ownership !== "pending") {
            setTarget(null);
            toast.success("Tu cuenta está lista para recibir dinero");

            return;
          }

          setTarget({
            bankAccountId: result.bankAccountId,
            masked: `•••• ${digits.slice(-4)}`,
            check: result.ownershipCheck,
            canCheck: result.status === "verified",
            error:
              result.ownershipCheckError ??
              (result.status === "verified"
                ? null
                : result.status === "pending"
                  ? "Tu cuenta está en proceso con Banxico. Podrás comprobarla cuando esté activa."
                  : "Banxico no activó esta cuenta. Captúrala de nuevo."),
          });
          toast.info(result.reused ? "Esa CLABE ya estaba vinculada" : "Cuenta vinculada");
        }}
      />
    </section>
  );
}
