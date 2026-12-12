import { api } from "@cozi/backend/convex/_generated/api";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { ComponentType } from "react";
import {
  ChartBarIcon,
  ChatCircleTextIcon,
  CreditCardIcon,
  GlobeIcon,
  PackageIcon,
  PlusIcon,
  ReceiptIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";

import BankAccounts from "@/components/bank-accounts";
import { Field, Form, Page, field } from "@/components/cozi";
import { BusinessFields, businessFields } from "@/components/onboarding";
import SecurityAlerts from "@/components/security-alerts";
import { useProfile } from "@/lib/profile";

export const Route = createFileRoute("/_auth/business/")({ component: Business });

function Business() {
  const { business } = useProfile();
  const create = useMutation(api.businesses.create);
  const update = useMutation(api.businesses.update);
  const billing = useQuery(api.billing.invoices.isBillingEnabled, {});

  if (!business) {
    return (
      <Page title="Crea tu negocio" subtitle="Publica tu catálogo y recibe pagos con Cozi.">
        <Form
          submit="Crear negocio"
          onSubmit={async (data) => {
            await create(businessFields(data));
            toast.success("Negocio creado");
          }}
        >
          <BusinessFields />
        </Form>
      </Page>
    );
  }

  return (
    <Page title={business.name} subtitle={business.handle ? `@${business.handle}` : undefined} wide>
      <SecurityAlerts />
      <nav
        aria-label="Gestionar negocio"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
      >
        <Tile
          to="/business/new-order"
          title="Nuevo pedido"
          detail="Cobra en el mostrador"
          Icon={PlusIcon}
        />
        <Tile
          to="/business/orders"
          title="Pedidos"
          detail="Por pagar y por entregar"
          Icon={ReceiptIcon}
        />
        <Tile
          to="/business/closeout"
          title="Corte diario"
          detail="Totales y CSV del día"
          Icon={ChartBarIcon}
        />
        <Tile
          to="/business/catalog"
          title="Catálogo"
          detail="Productos y precios"
          Icon={PackageIcon}
        />
        {billing?.enabled && (
          <Tile
            to="/business/billing"
            title="Cobro mensual"
            detail="Tu plan de Cozi"
            Icon={CreditCardIcon}
          />
        )}
        <Tile
          to="/messages"
          title="Mensajes"
          detail="Habla con tus clientes"
          Icon={ChatCircleTextIcon}
        />
        {business.handle && (
          <Link
            to="/b/$handle"
            params={{ handle: business.handle }}
            className="panel flex flex-col gap-3 hover:bg-foreground/5"
          >
            <span className="icon-chip">
              <GlobeIcon aria-hidden className="size-5" />
            </span>
            <span>
              <span className="block font-semibold">Página pública</span>
              <span className="block text-sm text-muted-foreground">Mírala como tu cliente</span>
            </span>
          </Link>
        )}
      </nav>
      <div className="grid items-start gap-6 md:grid-cols-2">
        <Form
          id="configurar-pedidos"
          submit="Guardar negocio"
          onSubmit={async (data) => {
            await update({
              businessId: business._id,
              name: field(data, "name"),
              category: field(data, "category"),
              status: data.has("active") ? "active" : "paused",
              acceptingOrders: data.has("takingOrders"),
              tipsEnabled: data.has("tips"),
            });
            toast.success("Negocio actualizado");
          }}
        >
          <h2 className="section-title">Perfil del negocio</h2>
          <Field
            name="name"
            label="Nombre"
            defaultValue={business.name}
            minLength={2}
            maxLength={50}
            required
          />
          <Field
            name="category"
            label="Categoría"
            defaultValue={business.category ?? ""}
            maxLength={40}
          />
          <label className="flex min-h-11 items-center justify-between gap-4">
            <span>Publicar mi negocio</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              name="active"
              defaultChecked={business.status === "active"}
            />
          </label>
          <label className="flex min-h-11 items-center justify-between gap-4">
            <span>Aceptar pedidos</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              name="takingOrders"
              defaultChecked={business.acceptingOrders}
            />
          </label>
          <label className="flex min-h-11 items-center justify-between gap-4">
            <span>Permitir propinas</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              name="tips"
              defaultChecked={business.tipsEnabled}
            />
          </label>
        </Form>
        <div id="cuenta-receptora" className="stack">
          <h2 className="section-title">Cuenta bancaria del negocio</h2>
          <BankAccounts businessId={business._id} />
        </div>
      </div>
    </Page>
  );
}

function Tile({
  to,
  title,
  detail,
  Icon,
}: {
  to:
    | "/business/new-order"
    | "/business/orders"
    | "/business/closeout"
    | "/business/catalog"
    | "/business/billing"
    | "/messages";
  title: string;
  detail: string;
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}) {
  return (
    <Link to={to} className="panel flex flex-col gap-3 hover:bg-foreground/5">
      <span className="icon-chip">
        <Icon aria-hidden className="size-5" />
      </span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{detail}</span>
      </span>
    </Link>
  );
}
