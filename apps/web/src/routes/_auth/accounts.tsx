import { createFileRoute } from "@tanstack/react-router";

import BankAccounts from "@/components/bank-accounts";
import { Page } from "@/components/cozi";
import SecurityAlerts from "@/components/security-alerts";
import { useProfile } from "@/lib/profile";

export const Route = createFileRoute("/_auth/accounts")({ component: Accounts });

function Accounts() {
  const { business } = useProfile();

  return (
    <Page
      title="Cuenta bancaria"
      subtitle="Vincula y comprueba tu CLABE para recibir pagos por CoDi."
    >
      <SecurityAlerts />
      <BankAccounts />
      {business && (
        <section className="stack">
          <h2 className="section-title">Cuenta del negocio</h2>
          <BankAccounts businessId={business._id} />
        </section>
      )}
    </Page>
  );
}
