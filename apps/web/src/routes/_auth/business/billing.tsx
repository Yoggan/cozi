import { api } from "@cozi/backend/convex/_generated/api";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import type { InvoiceStatus } from "@cozi/backend/convex/schema";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import qrcode from "qrcode-generator";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Amount, Empty, Loading, Page } from "@/components/cozi";
import { errorMessage } from "@/lib/cozi";
import { useProfile } from "@/lib/profile";

export const Route = createFileRoute("/_auth/business/billing")({ component: Billing });

const STATUS_LABELS: Record<InvoiceStatus, string> = {
  pending: "Por pagar",
  paid: "Pagada",
  overdue: "Vencida",
  void: "Anulada",
};

function monthLabel(periodKey: string) {
  const [year, month] = periodKey.split("-").map(Number);

  return new Intl.DateTimeFormat("es-MX", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function statusClass(status: InvoiceStatus) {
  if (status === "paid") {
    return "text-success";
  }

  if (status === "overdue") {
    return "text-warning";
  }

  if (status === "pending") {
    return "text-warning";
  }

  return "text-muted-foreground";
}

function Billing() {
  const { business } = useProfile();

  const billing = useQuery(
    api.billing.invoices.getBusinessBilling,
    business ? { businessId: business._id, supportsQrString: true } : "skip",
  );

  const createInvoiceCharge = useAction(api.billing.actions.createInvoiceCharge);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);
  const [busy, setBusy] = useState(false);

  const qrString = billing?.activeCharge?.qrString;
  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);

  if (!business) {
    return (
      <Page title="Cobro mensual" subtitle="Publica tu negocio para empezar a vender con Cozi.">
        <Link to="/business" className={buttonVariants()}>
          Crear negocio
        </Link>
      </Page>
    );
  }

  if (!billing) {
    return (
      <Page title="Cobro mensual">
        <Loading />
      </Page>
    );
  }

  if (!billing.enabled) {
    return (
      <Page title="Cobro mensual" subtitle="Cozi es gratis mientras crecemos.">
        <Empty>
          El cobro mensual todavía no está activo. Tus ventas y tus envíos no tienen costo.
        </Empty>
      </Page>
    );
  }

  const { usage, invoices, activeCharge, outstanding } = billing;

  const unpaid = outstanding[0] ?? null;

  const charge =
    activeCharge && unpaid && activeCharge.invoiceId === unpaid.invoiceId ? activeCharge : null;

  const qrImageUrl = charge ? (generatedQr ?? charge.qrImageUrl) : null;

  // Un cobro vigente manda: pedir el otro método reutilizaría el mismo intento.
  const pushActive = charge?.method === "codi_push";
  const qrActive = charge?.method === "codi_qr";

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);

    try {
      await action();
    } catch (error: unknown) {
      toast.error(errorMessage(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page
      title="Cobro mensual"
      subtitle="Paga solo por lo que vendes: $1 por pedido después de los primeros 30 del mes, con tope de $199. Los envíos entre personas siempre son gratis."
      wide
    >
      <nav aria-label="Gestionar negocio" className="flex flex-wrap gap-2">
        <Link to="/business" className={buttonVariants({ variant: "secondary" })}>
          Mi negocio
        </Link>
        <Link to="/business/orders" className={buttonVariants({ variant: "secondary" })}>
          Pedidos
        </Link>
        <Link to="/business/catalog" className={buttonVariants({ variant: "secondary" })}>
          Catálogo
        </Link>
        <Link to="/business/closeout" className={buttonVariants({ variant: "secondary" })}>
          Corte diario
        </Link>
      </nav>

      <section className="panel stack" aria-labelledby="uso-mensual">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="uso-mensual" className="section-title">
            {monthLabel(usage.periodKey)}
          </h2>
          <span className="text-sm text-muted-foreground">
            {usage.timeZone === "America/Hermosillo" ? "Hora de Hermosillo" : usage.timeZone}
          </span>
        </div>
        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-muted-foreground">Pedidos cobrados</dt>
            <dd className="amount">
              {usage.paidOrderCount}
              {usage.capped ? "+" : ""}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Incluidos sin costo</dt>
            <dd className="amount">{usage.freeOrderCount}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Con costo</dt>
            <dd className="amount">{usage.billableOrderCount}</dd>
          </div>
        </dl>
        <p className="text-muted-foreground">
          Estimado del mes: <Amount cents={usage.estimatedAmountCents} className="font-semibold" />{" "}
          IVA incluido. Te facturamos al cerrar el mes, por lo vendido.
        </p>
      </section>

      {unpaid && (
        <section className="panel stack" aria-labelledby="pagar-factura">
          <h2 id="pagar-factura" className="section-title">
            Factura de {monthLabel(unpaid.periodKey)}
          </h2>
          <p className="text-muted-foreground">
            {STATUS_LABELS[unpaid.status]} ·{" "}
            <Amount cents={unpaid.amountCents} className="font-semibold" /> IVA incluido. Vence el{" "}
            {new Intl.DateTimeFormat("es-MX", { dateStyle: "long" }).format(unpaid.dueAt)}.
          </p>

          {qrImageUrl ? (
            <figure className="space-y-2">
              <img
                src={qrImageUrl}
                alt="Código QR de CoDi para pagar la factura"
                className="aspect-square w-full max-w-56 rounded-md bg-brand-foreground p-3"
              />
              <figcaption className="text-sm text-muted-foreground">
                Escanea el código desde tu app bancaria.
              </figcaption>
            </figure>
          ) : null}

          {charge?.deepLink && (
            <a href={charge.deepLink} className={buttonVariants({ variant: "secondary" })}>
              Abrir CoDi
            </a>
          )}

          {pushActive && (
            <p className="text-sm text-muted-foreground">
              Ya enviamos el cobro a tu celular. Confírmalo en tu app bancaria o espera a que
              termine para generar un QR.
            </p>
          )}
          <p role="status" className="empty:hidden text-sm text-muted-foreground">
            {busy ? "Procesando la solicitud…" : ""}
          </p>
          <div className="flex flex-wrap gap-2" aria-busy={busy}>
            <Button
              disabled={busy || pushActive}
              onClick={() =>
                run(async () => {
                  const created = await createInvoiceCharge({
                    invoiceId: unpaid.invoiceId,
                    supportsQrString: true,
                    method: "qr",
                  });

                  toast.success(
                    created.method === "codi_qr"
                      ? "Cobro listo para escanear"
                      : "Ya hay un cobro enviado a tu celular",
                  );
                }, "No pudimos generar el cobro")
              }
            >
              Pagar con QR
            </Button>
            <Button
              variant="secondary"
              disabled={busy || qrActive}
              onClick={() =>
                run(async () => {
                  const created = await createInvoiceCharge({
                    invoiceId: unpaid.invoiceId,
                    supportsQrString: true,
                    method: "push",
                  });

                  toast.success(
                    created.method === "codi_push"
                      ? "Te enviamos el cobro a tu celular"
                      : "Ya hay un QR vigente para esta factura",
                  );
                }, "No pudimos enviar el cobro")
              }
            >
              Enviar a mi celular
            </Button>
            {charge && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await refreshPayment({ paymentId: charge.paymentId });

                    toast.success(
                      result.status === "succeeded" ? "Factura pagada" : "El cobro sigue pendiente",
                    );
                  }, "No pudimos revisar el cobro")
                }
              >
                Ya pagué
              </Button>
            )}
          </div>
          {unpaid.lastChargeError && (
            <p className="text-sm text-muted-foreground">
              El último intento de cobro no se completó. Puedes reintentarlo aquí o seguir
              vendiendo: tu negocio no se detiene por una factura pendiente.
            </p>
          )}
        </section>
      )}

      <section className="panel stack" aria-labelledby="historial-facturas">
        <h2 id="historial-facturas" className="section-title">
          Facturas
        </h2>
        {invoices.length === 0 ? (
          <Empty>
            Aún no tienes facturas. La primera llega cuando cierres un mes con más de 30 pedidos.
          </Empty>
        ) : (
          <ul className="stack">
            {invoices.map((invoice) => (
              <li
                key={invoice.invoiceId}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-3 last:border-0 last:pb-0"
              >
                <div>
                  <p className="font-semibold">{monthLabel(invoice.periodKey)}</p>
                  <p className="text-sm text-muted-foreground">
                    {invoice.paidOrderCount} pedidos · {invoice.billableOrderCount} con costo ·{" "}
                    {invoice.number}
                  </p>
                </div>
                <div className="text-right">
                  <Amount cents={invoice.amountCents} />
                  <p className={`text-sm font-semibold ${statusClass(invoice.status)}`}>
                    {STATUS_LABELS[invoice.status]}
                    {invoice.paidAt
                      ? ` · ${new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" }).format(invoice.paidAt)}`
                      : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">
          Cobramos en atraso, una factura por mes, con CoDi a la cuenta de Cozi. La factura fiscal
          (CFDI) todavía no está disponible.
        </p>
      </section>
    </Page>
  );
}
