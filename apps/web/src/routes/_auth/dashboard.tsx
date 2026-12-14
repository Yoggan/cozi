import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { Link, Navigate, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import type { ComponentType, ReactNode } from "react";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  BankIcon,
  CaretRightIcon,
  ChartBarIcon,
  CopyIcon,
  PlusIcon,
  ReceiptIcon,
  ScanIcon,
  ShareNetworkIcon,
} from "@phosphor-icons/react";

import { RecentActivity } from "@/components/activity-list";
import { Amount, Avatar, Loading, copyText, shareText } from "@/components/cozi";
import { RecentBusinessOrders } from "@/components/business-order-list";
import { FirstPaymentChecklist } from "@/components/first-payment-checklist";
import SecurityAlerts from "@/components/security-alerts";
import { bankAccountState } from "@/lib/bank-accounts";
import { contactLabel } from "../../../../shared/identity";
import { BUSINESS_SUMMARY_LIMIT, businessSummary } from "../../../../shared/business-orders";
import { useProfile } from "@/lib/profile";

type DashboardSearch = { negocio?: string };

export const Route = createFileRoute("/_auth/dashboard")({
  validateSearch: (search: { negocio?: unknown }): DashboardSearch => ({
    negocio: typeof search.negocio === "string" ? search.negocio : undefined,
  }),
  component: Dashboard,
});

function Dashboard() {
  const profile = useProfile();
  const { negocio } = Route.useSearch();

  if (negocio) {
    return <Navigate to="/b/$handle" params={{ handle: negocio }} replace />;
  }

  if (profile.accountType === "business" && profile.business) {
    const business = profile.business;

    return (
      <main id="contenido" className="page">
        <h1 className="sr-only">{business.name}</h1>
        <SecurityAlerts />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <HandleHero
              eyebrow="Negocio · MXN"
              title={business.name}
              handle={business.handle}
              business
            >
              <RoundAction to="/business/new-order" label="Nuevo pedido" Icon={PlusIcon} primary />
              <RoundAction to="/business/orders" label="Pedidos" Icon={ReceiptIcon} />
              <RoundAction to="/scan" label="Escanear" Icon={ScanIcon} />
              <RoundAction to="/business/closeout" label="Corte" Icon={ChartBarIcon} />
            </HandleHero>
            <BusinessTotals businessId={business._id} />
            <FirstPaymentChecklist business={business} />
          </div>
          <Card title="Pedidos recientes" to="/business/orders" more="Ver pedidos">
            <RecentBusinessOrders businessId={business._id} limit={5} />
          </Card>
        </div>
      </main>
    );
  }

  return (
    <main id="contenido" className="page">
      <h1 className="sr-only">Hola, {profile.displayName}</h1>
      <SecurityAlerts />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <HandleHero eyebrow="Personal · MXN" handle={profile.handle}>
            <RoundAction to="/send" label="Enviar" Icon={ArrowUpRightIcon} primary />
            <RoundAction to="/scan" label="Escanear" Icon={ScanIcon} />
            <RoundAction to="/request" label="Cobrar" Icon={ArrowDownLeftIcon} />
            <RoundAction to="/accounts" label="Cuenta" Icon={BankIcon} />
          </HandleHero>
          <ReceivingAccountCard />
          <ContactsStrip />
        </div>
        <Card title="Actividad reciente" to="/activity" more="Ver todo">
          <RecentActivity limit={6} />
        </Card>
      </div>
    </main>
  );
}

function ReceivingAccountCard() {
  const profile = useProfile();
  const accounts = useQuery(api.users.listBankAccounts);
  const states = accounts?.map((account) => bankAccountState(account)) ?? [];
  const needsCheck = states.some((state) => state.canCheck);
  const needsRecapture = states.some((state) => state.canRecapture);
  const reviewing = states.some((state) => state.canRefresh);

  if (profile.hasReceivingAccount) {
    return null;
  }

  const copy = needsCheck
    ? {
        title: "Comprueba tu cuenta",
        body: "Paga $0.01 desde tu CLABE para comprobar que es tuya y empezar a recibir. El centavo no se devuelve.",
        action: "Comprobar",
      }
    : needsRecapture
      ? {
          title: "Tu cuenta no quedó activa",
          body: "Captura otra CLABE o revisa el estado en Cuenta bancaria.",
          action: "Revisar cuenta",
        }
      : reviewing
        ? {
            title: "Tu cuenta está en revisión",
            body: "Banxico la revisa en 1 a 5 días hábiles. Cuando esté activa te pediremos comprobarla con $0.01.",
            action: "Ver estado",
          }
        : {
            title: "Vincula tu cuenta bancaria",
            body: "Agrega tu CLABE una sola vez para recibir pagos y cobrar por CoDi.",
            action: "Agregar CLABE",
          };

  return (
    <section className="panel space-y-4">
      <div>
        <h2 className="text-[1.375rem] leading-tight font-semibold tracking-tight">{copy.title}</h2>
        <p className="mt-1 tabular-nums text-muted-foreground">{copy.body}</p>
      </div>
      <Link
        to="/accounts"
        className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-primary px-6 font-semibold text-primary-foreground hover:bg-primary/90"
      >
        {copy.action}
      </Link>
    </section>
  );
}

function HandleHero({
  eyebrow,
  title,
  handle,
  business = false,
  children,
}: {
  eyebrow: string;
  title?: string;
  handle: string | null | undefined;
  business?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="panel space-y-6 px-4 py-8 text-center sm:py-10">
      <div className="space-y-2">
        <p className="eyebrow">{eyebrow}</p>
        {title && <p className="text-lg font-semibold">{title}</p>}
        <p className="text-[clamp(1.75rem,8vw,2.5rem)] leading-none font-extrabold tracking-[-0.05em] [overflow-wrap:anywhere]">
          {handle ? `@${handle}` : "Sin @handle"}
        </p>
        <p className="text-sm text-muted-foreground">CoDi · Sin compartir tu CLABE</p>
      </div>
      {handle && (
        <div className="flex justify-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void copyText(`@${handle}`, "@handle copiado")}
          >
            <CopyIcon /> Copiar
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void shareText(
                `@${handle}`,
                business ? new URL(`/b/${handle}`, window.location.origin).href : undefined,
              )
            }
          >
            <ShareNetworkIcon /> Compartir
          </Button>
        </div>
      )}
      <nav
        aria-label="Acciones"
        className="flex flex-wrap justify-evenly gap-2 sm:justify-center sm:gap-10"
      >
        {children}
      </nav>
    </section>
  );
}

function RoundAction({
  to,
  label,
  Icon,
  primary = false,
}: {
  to:
    | "/send"
    | "/scan"
    | "/request"
    | "/accounts"
    | "/business/new-order"
    | "/business/orders"
    | "/business/closeout";
  label: string;
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  primary?: boolean;
}) {
  return (
    <Link to={to} className="group grid justify-items-center gap-2 text-sm font-semibold">
      <span
        className={`grid size-14 place-items-center rounded-full border transition-transform group-hover:-translate-y-0.5 ${primary ? "border-transparent bg-primary text-primary-foreground" : "bg-secondary"}`}
      >
        <Icon aria-hidden className="size-6" />
      </span>
      {label}
    </Link>
  );
}

function Card({
  title,
  to,
  more,
  children,
}: {
  title: string;
  to: "/activity" | "/business/orders" | "/contacts";
  more: string;
  children: ReactNode;
}) {
  return (
    <section className="panel h-fit space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="section-title">{title}</h2>
        <Link
          to={to}
          className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground"
        >
          {more} <CaretRightIcon aria-hidden className="size-4" />
        </Link>
      </div>
      {children}
    </section>
  );
}

function BusinessTotals({ businessId }: { businessId: Id<"businesses"> }) {
  const orders = useQuery(api.orders.listBusinessOrders, {
    businessId,
    limit: BUSINESS_SUMMARY_LIMIT,
  });

  if (!orders) {
    return <Loading />;
  }

  const summary = businessSummary(orders);

  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-4">
        <div className="panel">
          <dt className="text-sm text-muted-foreground">Cobrado</dt>
          <dd className="mt-1 text-xl text-success">
            <Amount cents={summary.collectedCents} />
          </dd>
        </div>
        <div className="panel">
          <dt className="text-sm text-muted-foreground">Por cobrar</dt>
          <dd className="mt-1 text-xl">
            <Amount cents={summary.pendingCents} />
          </dd>
          <dd className="text-xs text-muted-foreground">{summary.pendingLabel}</dd>
        </div>
      </dl>
      <p className="text-sm text-muted-foreground">{summary.caption}</p>
    </div>
  );
}

function ContactsStrip() {
  const data = useQuery(api.contacts.suggestions);
  const contacts = data ? [...data.saved, ...data.recent].slice(0, 6) : undefined;

  return (
    <Card title="Contactos" to="/contacts" more="Ver contactos">
      {!contacts ? (
        <Loading />
      ) : contacts.length === 0 ? (
        <p className="py-2 text-muted-foreground">Guarda un @handle para tenerlo a la mano.</p>
      ) : (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-3 xl:grid-cols-6">
          {contacts.map((contact) => (
            <li key={contact.handle} className="min-w-0">
              <Link
                to={contact.canSend ? "/send" : "/request"}
                search={{ handle: contact.handle }}
                aria-label={`${contact.canSend ? "Enviar a" : "Cobrar a"} ${contactLabel(contact)}`}
                className="grid min-w-0 grid-cols-1 justify-items-center gap-1.5 rounded-md px-1 py-3 hover:bg-foreground/5"
              >
                <Avatar name={contact.nickname ?? contact.displayName} />
                <span className="max-w-full truncate text-sm font-semibold">
                  {contact.nickname ?? contact.displayName}
                </span>
                <span className="max-w-full text-center text-xs wrap-anywhere text-muted-foreground">
                  @{contact.handle}
                </span>
                {contact.source === "recent" && (
                  <span className="text-xs font-medium text-muted-foreground">Reciente</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
