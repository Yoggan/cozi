import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { CaretDownIcon } from "@phosphor-icons/react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { toast } from "sonner";

import { Amount, Empty, Form, Loading, Page, copyText, field } from "@/components/cozi";
import OrderPayment, { useDeadline } from "@/components/order-payment";
import { Activity, OrderRefund } from "@/components/order-refund";
import OrderSplit from "@/components/order-split";
import RequestClosure from "@/components/request-closure";
import SplitRequest from "@/components/split-request";
import { dateTime, paid, payable } from "@/lib/cozi";
import { centsFromInput } from "../../../../../shared/amount";
import { personalPaymentText } from "../../../../../shared/payment-bubble";
import {
  buyerOrderLabels,
  sellerOrderLabels,
  orderCustomerName,
} from "../../../../../shared/business-orders";
import { orderActivity, refundOutcome } from "../../../../../shared/refund-order";

export const Route = createFileRoute("/_auth/order/$publicId")({ component: OrderPage });

const paymentMethodLabels = {
  codi_qr: "CoDi QR",
  codi_push: "Notificación CoDi",
  payment_link: "Enlace de pago",
};

function OrderPage() {
  const { publicId } = Route.useParams();
  const order = useQuery(api.orders.getByPublicId, { publicId, supportsQrString: true });

  if (order === undefined) {
    return (
      <Page title="Detalle">
        <Loading />
      </Page>
    );
  }

  if (!order) {
    return (
      <Page title="Pago no disponible">
        <Empty>Revisa el enlace o abre el movimiento desde Actividad.</Empty>
      </Page>
    );
  }

  return <OrderDetail key={publicId} order={order} />;
}

function OrderDetail({
  order,
}: {
  order: NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;
}) {
  const navigate = useNavigate();
  const thread = useQuery(api.messages.getOrderThreadState, { orderPublicId: order.publicId });
  const startThread = useMutation(api.messages.getOrCreateOrderThread);
  const saveContact = useMutation(api.contacts.save);

  const counterpartSaved = useQuery(
    api.contacts.isSaved,
    order.counterpart.handle && !order.business ? { handle: order.counterpart.handle } : "skip",
  );

  const fulfill = useMutation(api.orders.fulfill);
  const cancel = useMutation(api.orders.cancel);
  const markReturned = useMutation(api.orders.markDuplicatePaymentReturned);
  const deadlineElapsed = useDeadline(order.expiresAt);
  const status = deadlineElapsed && payable(order.status) ? "expired" : order.status;
  const settled = paid(status);
  const incoming = order.direction === "in";
  const business = order.business;
  const refund = refundOutcome(order.financialStatus);

  const payment =
    order.p2pKind &&
    personalPaymentText({
      kind: order.p2pKind,
      direction: order.direction,
      status,
      codi: order.codi?.kind,
    });

  const settlementException = order.settlementException;

  const counterpartLabel = order.counterpart.handle
    ? `@${order.counterpart.handle}`
    : order.counterpart.name;

  const title = business
    ? "Detalle del pedido"
    : order.billSplitId
      ? "Tu parte de la cuenta"
      : "Detalle del pago";

  return (
    <Page title={title}>
      {business ? (
        <article className="overflow-hidden rounded-xl border bg-card text-card-foreground">
          <header className="flex flex-wrap items-end justify-between gap-4 px-5 py-6 sm:px-7">
            <div className="min-w-0 space-y-1">
              <h2 className="break-words text-xl font-semibold">Pedido {order.publicId}</h2>
              <p className="text-sm text-muted-foreground">
                {business.name} ·{" "}
                {incoming ? orderCustomerName(order.customer, order.channel) : counterpartLabel}
              </p>
              <p className="text-sm">
                {incoming ? sellerOrderLabels[status] : buyerOrderLabels[status]}
              </p>
              {refund && <p className="text-sm">{refund}</p>}
            </div>
            <div>
              <p className="text-sm text-muted-foreground">
                {settled ? "Pago original" : "Total del pedido"}
              </p>
              <p>
                <Amount
                  cents={order.totalCents}
                  className={incoming && settled && !refund ? "text-3xl text-success" : "text-3xl"}
                />{" "}
                {order.currency}
              </p>
              {order.paidAt && (
                <p className="text-xs text-muted-foreground">
                  {order.payment && `${paymentMethodLabels[order.payment.method]} · `}
                  {dateTime(order.paidAt)}
                </p>
              )}
              {payable(status) && order.expiresAt > 0 && (
                <p className="text-xs text-muted-foreground">Vence {dateTime(order.expiresAt)}</p>
              )}
            </div>
          </header>
          <OrderRefund order={order} />
          <section className="space-y-3 border-t bg-muted/30 px-5 py-5 sm:px-7">
            <h2 className="section-title">Actividad del pedido</h2>
            <Activity history={orderActivity(order, order.refundRequest, order.refund)} />
          </section>
        </article>
      ) : (
        <div className="panel space-y-2 text-center">
          <p className="text-sm font-semibold text-muted-foreground">
            {payment ? `${payment.title} · ${payment.status}` : buyerOrderLabels[status]}
          </p>
          <Amount
            cents={order.totalCents}
            className={`block text-[clamp(1.75rem,8.5vw,3rem)] ${settled && incoming ? "text-success" : ""}`}
          />
          <p className="text-sm text-muted-foreground">MXN</p>
          <p className="break-words">{order.note ?? order.items[0]?.name ?? "Pago Cozi"}</p>
          <p className="text-sm text-muted-foreground">{counterpartLabel}</p>
          <p className="text-sm text-muted-foreground">
            {dateTime(order.paidAt ?? order.createdAt)}
          </p>
          {payable(status) && order.expiresAt > 0 && (
            <p className="text-sm text-muted-foreground">Vence {dateTime(order.expiresAt)}</p>
          )}
          {payable(status) && order.p2pKind === "request" && order.expiresAt === 0 && (
            <p className="text-sm text-muted-foreground">Sin vencimiento</p>
          )}
        </div>
      )}
      {business && (
        <section className="panel stack">
          <h2 className="section-title">Artículos</h2>
          <ul className="divide-y">
            {order.items.map((item, index) => (
              <li key={`${index}-${item.name}`} className="flex justify-between gap-3 py-3">
                <span className="min-w-0 break-words">
                  {item.quantity} × {item.name}
                </span>
                <Amount cents={item.totalCents} className="shrink-0" />
              </li>
            ))}
            {order.discountCents > 0 && (
              <li className="flex justify-between gap-3 py-3">
                Descuento <Amount cents={order.discountCents} />
              </li>
            )}
            {order.tipCents > 0 && (
              <li className="flex justify-between gap-3 py-3">
                Propina <Amount cents={order.tipCents} />
              </li>
            )}
          </ul>
          {order.note && <p className="text-muted-foreground">{order.note}</p>}
        </section>
      )}
      {settlementException && (
        <section className="panel stack" role="alert">
          <h2 className="section-title">Pago confirmado pendiente de revisión</h2>
          <p className="text-muted-foreground">
            Pey confirmó un pago después de liberar el inventario reservado. Revisa las existencias
            antes de entregar o reembolsar y no generes otro cobro.
          </p>
        </section>
      )}
      {order.duplicatePayments.map((duplicate) => (
        <section key={duplicate.paymentId} className="panel stack" role="status">
          <h2 className="section-title">
            {incoming ? "Recibiste este pago dos veces" : "Pagaste dos veces"}
          </h2>
          <p className="text-muted-foreground">
            {incoming ? (
              <>
                Devuélvele <Amount cents={duplicate.amountCents} /> a {counterpartLabel} con una
                transferencia desde tu banco. El dinero llegó directo a tu cuenta, así que Cozi no
                puede devolverlo por ti.
              </>
            ) : (
              <>
                {duplicate.returnedBy === "cozi" ? "Cozi" : counterpartLabel} recibió{" "}
                <Amount cents={duplicate.amountCents} /> de más y te lo va a devolver.
                {duplicate.returnedBy === "seller" && " Escríbele si no te llega."}
              </>
            )}
          </p>
          {incoming && (
            <Form
              className="stack"
              submit="Ya lo devolví"
              variant="secondary"
              onSubmit={async () => {
                await markReturned({ paymentId: duplicate.paymentId });
                toast.success("Listo, lo marcamos como devuelto");
              }}
            />
          )}
        </section>
      ))}
      {order.p2pKind === "request" && incoming && !order.customer.handle && payable(status) && (
        <>
          {!order.isBillSplitRequest && (
            <ShareRequest
              orderId={order.orderId}
              publicId={order.publicId}
              enabled={order.publicCheckout}
              fullTotalCents={order.splitRole ? null : order.totalCents}
            />
          )}
          {order.splitRole !== "share" && (
            <SplitRequest
              orderId={order.orderId}
              totalCents={order.totalCents}
              split={order.splitRole === "parent"}
              readOnly={order.isBillSplitRequest}
            />
          )}
        </>
      )}
      {order.splitRole === "parent" && incoming && <RequestClosure orderId={order.orderId} />}
      {!order.splitRole && <OrderPayment order={order} status={status} />}
      {business && incoming && status === "paid" && (
        <Form
          submit="Marcar como entregado"
          variant="secondary"
          onSubmit={() => fulfill({ orderId: order.orderId })}
        />
      )}
      {business &&
        incoming &&
        !settlementException &&
        (payable(status) || status === "expired") && (
          <details className="panel">
            <summary className="cursor-pointer font-semibold">Cancelar pedido</summary>
            <Form
              className="mt-3"
              submit="Confirmar cancelación"
              variant="destructive"
              onSubmit={() => cancel({ orderId: order.orderId })}
            />
          </details>
        )}
      <OrderSplit
        orderId={order.orderId}
        splitId={order.billSplitId}
        canSplit={settled && !incoming && !order.billSplitId && !order.splitRole}
        totalCents={order.totalCents}
      />
      <div className="flex flex-wrap gap-2">
        {thread?.threadId ? (
          <Link
            to="/messages/$threadId"
            params={{ threadId: thread.threadId }}
            className={buttonVariants({ variant: "secondary" })}
          >
            Ver mensajes
          </Link>
        ) : (
          thread?.canMessage && (
            <Form
              className="stack"
              submit="Enviar mensaje"
              variant="secondary"
              fallback="No pudimos abrir la conversación."
              onSubmit={async () => {
                const result = await startThread({ orderPublicId: order.publicId });
                await navigate({
                  to: "/messages/$threadId",
                  params: { threadId: result.threadId },
                });
              }}
            />
          )
        )}
        {!business && order.counterpart.handle && counterpartSaved === false && (
          <Form
            className="stack rounded-lg bg-muted/50 p-4"
            submit="Guardar contacto"
            variant="secondary"
            onSubmit={async () => {
              if (order.counterpart.handle) {
                await saveContact({ handle: order.counterpart.handle });
              }

              toast.success("Contacto guardado");
            }}
          >
            <div>
              <p className="font-semibold">¿Guardar a {counterpartLabel}?</p>
              <p className="text-sm text-muted-foreground">
                Para enviarle o cobrarle más rápido la próxima vez.
              </p>
            </div>
          </Form>
        )}
      </div>
    </Page>
  );
}

/**
 * A Request with no assigned payer is private until its owner chooses to share it. Sharing
 * needs no payer info; once on, it stays on (an attempt may be settling).
 */
function ShareRequest({
  orderId,
  publicId,
  enabled,
  fullTotalCents,
}: {
  orderId: Id<"orders">;
  publicId: string;
  enabled: boolean;
  fullTotalCents: number | null;
}) {
  const enable = useMutation(api.p2p.enablePublicCheckout);
  const correctTotal = useMutation(api.p2p.correctRequestTotal);
  const url = `${window.location.origin}/cobro/${publicId}`;
  const text = `Te mandé un cobro por Cozi. Págalo desde tu banco: ${url}`;

  if (!enabled) {
    return (
      <section className="panel stack">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <h2 className="section-title">Comparte el cobro</h2>
            <CaretDownIcon
              aria-hidden="true"
              className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
          </summary>
          <p className="mt-3 text-muted-foreground">
            Genera un enlace para que quien lo reciba pague desde su banco, sin cuenta de Cozi ni
            datos del pagador. Una vez activo, el enlace no se puede desactivar. Si ya mostraste un
            código o enviaste una solicitud de pago para este cobro, no puedes crear un enlace.
            Revisa el estado del pago antes de volver a cobrar el mismo importe.
          </p>
        </details>
        <Form
          className="stack"
          submit="Crear enlace para compartir"
          fallback="No pudimos crear el enlace."
          onSubmit={async () => {
            await enable({ orderId });
          }}
        />
      </section>
    );
  }

  return (
    <section className="panel stack">
      <h2 className="section-title">Comparte el cobro</h2>
      <p className="text-muted-foreground">
        Quien abra este enlace puede pagar desde su banco, sin cuenta de Cozi.
      </p>
      <div className="flex flex-wrap gap-2">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants()}
        >
          Compartir por WhatsApp
        </a>
        <Button variant="secondary" onClick={() => void copyText(url, "Enlace copiado")}>
          Copiar enlace
        </Button>
      </div>
      {fullTotalCents !== null && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Corregir el monto total</summary>
          <Form
            key={fullTotalCents}
            className="mt-3"
            submit="Guardar monto"
            variant="secondary"
            onSubmit={async (data) => {
              const totalCents = centsFromInput(field(data, "total"));

              if (totalCents === null) {
                throw new ConvexError("Escribe un monto con hasta dos decimales.");
              }

              await correctTotal({ orderId, totalCents });
              toast.success("Monto actualizado. El enlace sigue siendo el mismo.");
            }}
          >
            <label className="field">
              Nuevo total (MXN)
              <input
                className="field-control"
                name="total"
                inputMode="decimal"
                defaultValue={(fullTotalCents / 100).toFixed(2)}
                required
              />
            </label>
          </Form>
        </details>
      )}
    </section>
  );
}
