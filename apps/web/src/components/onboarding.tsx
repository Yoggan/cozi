import { handleGuidance } from "../../../shared/identity";
import { api } from "@cozi/backend/convex/_generated/api";
import { HANDLE_PATTERN } from "@cozi/backend/convex/lib/identifiers";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import BankAccounts from "@/components/bank-accounts";
import { Field, Form, Loading, Page, field } from "@/components/cozi";
import SignOutForm from "@/components/sign-out-form";
import type { Profile } from "@/lib/profile";

export function BusinessFields() {
  return (
    <>
      <Field
        name="businessName"
        label="Nombre de tu negocio"
        required
        minLength={2}
        maxLength={50}
        autoComplete="organization"
      />
      <Field
        name="businessHandle"
        label="@handle del negocio"
        maxLength={21}
        autoCapitalize="none"
        autoCorrect="off"
        hint="Opcional. Si lo dejas vacío, usaremos el nombre del negocio."
      />
      <Field name="category" label="Categoría (opcional)" maxLength={40} />
    </>
  );
}

export function businessFields(data: FormData) {
  return {
    name: field(data, "businessName"),
    handle: field(data, "businessHandle") || undefined,
    category: field(data, "category") || undefined,
  };
}

export default function Onboarding({ profile }: { profile: Profile | null }) {
  // Una cuenta personal con @handle solo necesita vincular su cuenta para terminar.
  return profile?.handle && profile.accountType === "personal" ? (
    <AccountStep profile={profile} />
  ) : (
    <ProfileStep profile={profile} />
  );
}

function AccountStep({ profile }: { profile: Profile }) {
  const completeOnboarding = useMutation(api.users.completeOnboarding);

  return (
    <Page
      title="Vincula tu cuenta"
      subtitle="Agrega tu CLABE o tarjeta de débito una sola vez para recibir pagos con CoDi, sin comisiones."
    >
      <BankAccounts />
      {(profile.hasReceivingAccount || profile.hasPendingBankAccount) && (
        <Form className="stack" submit="Continuar" onSubmit={() => completeOnboarding({})} />
      )}
      <SignOutForm />
    </Page>
  );
}

function ProfileStep({ profile }: { profile: Profile | null }) {
  const authUser = useQuery(api.auth.getCurrentUser);
  const [openedAt] = useState(Date.now);

  const reservedHandle = useQuery(
    api.waitlist.getReservedHandle,
    profile?.handle ? "skip" : { now: openedAt },
  );

  const [handleHint, setHandleHint] = useState<string>();
  const loadingHandle = !profile?.handle && reservedHandle === undefined;
  const finishOnboarding = useMutation(api.users.finishOnboarding);
  const [accountType, setAccountType] = useState(profile?.accountType ?? "personal");
  const business = (profile?.accountType ?? accountType) === "business";

  return (
    <Page
      title="Configura tu cuenta"
      subtitle="Tu @handle sirve para encontrarte y pagarte. Una vez que lo guardes, será permanente."
    >
      <Form
        submit="Continuar"
        submitDisabled={loadingHandle}
        onSubmit={(data) =>
          finishOnboarding({
            accountType: profile?.accountType ?? accountType,
            displayName: field(data, "displayName"),
            handle: profile?.handle ?? field(data, "handle"),
            business: business && !profile?.business ? businessFields(data) : undefined,
          })
        }
      >
        {!profile && (
          <fieldset className="field">
            <legend className="mb-2">Tipo de cuenta</legend>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["personal", "Personal", "Envía, cobra y divide"],
                  ["business", "Negocio", "Catálogo, pedidos y corte"],
                ] as const
              ).map(([value, label, detail]) => (
                <label
                  key={value}
                  className={`cursor-pointer rounded-md border p-4 has-focus-visible:outline-2 has-focus-visible:outline-ring ${accountType === value ? "border-foreground bg-muted" : "border-input"}`}
                >
                  <input
                    type="radio"
                    name="accountType"
                    value={value}
                    checked={accountType === value}
                    onChange={() => setAccountType(value)}
                    className="sr-only"
                  />
                  <span className="block font-semibold">{label}</span>
                  <span className="block text-sm font-normal text-muted-foreground">{detail}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field
          name="displayName"
          label="Tu nombre"
          placeholder={authUser?.name ?? undefined}
          defaultValue={profile?.displayName ?? authUser?.name ?? ""}
          required
          minLength={2}
          maxLength={50}
        />
        {loadingHandle ? (
          <Loading />
        ) : (
          <Field
            key={reservedHandle ?? ""}
            name="handle"
            label="Tu @handle"
            defaultValue={profile?.handle ?? reservedHandle ?? ""}
            readOnly={Boolean(profile?.handle)}
            required
            minLength={3}
            maxLength={21}
            autoCapitalize="none"
            autoCorrect="off"
            pattern="@?[a-zA-Z0-9_]{3,20}"
            announceHint
            onChange={(event) => {
              const input = event.currentTarget;
              setHandleHint(handleGuidance(input.value.replace(/^@/, ""), input.validity.valid));
            }}
            hint={
              profile?.handle
                ? "Tu @handle es permanente."
                : (handleHint ??
                  handleGuidance(reservedHandle ?? "", HANDLE_PATTERN.test(reservedHandle ?? "")))
            }
          />
        )}
        {business && !profile?.business && <BusinessFields />}
      </Form>
      <SignOutForm />
    </Page>
  );
}
