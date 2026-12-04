import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";

import { Amount, Empty, Form, Loading, Page, copyText } from "@/components/cozi";
import OrderPayment, { useDeadline } from "@/components/order-payment";
import OrderSplit from "@/components/order-split";
import RequestClosure from "@/components/request-closure";
import SplitRequest from "@/components/split-request";
import {
  RefundPrototype,
  readRefundPrototypeVariant,
} from "@/components/refund-prototype/refund-prototype";
import type { RefundPrototypeVariant } from "@/components/refund-prototype/refund-prototype";
import { dateTime, orderLabels, paid, payable } from "@/lib/cozi";

export const Route = createFileRoute("/_auth/order/$publicId")({
  component: OrderPage,
  validateSearch: (search: { variant?: unknown }): { variant?: RefundPrototypeVariant } => ({
    variant: import.meta.env.DEV ? readRefundPrototypeVariant(search.variant) : undefined,
  }),
});

function OrderPage() {
  const { publicId } = Route.useParams();
  const { variant } = Route.useSearch();
  const navigate = Route.useNavigate();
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

  // Throwaway study: compare three refund layouts in the existing paid order via ?variant=A/B/C.
  if (import.meta.env.DEV && variant && order.business && paid(order.status)) {
    return (
      <RefundPrototype
        key={publicId}
        variant={variant}
        onVariantChange={(next) => void navigate({ search: { variant: next }, replace: true })}
        orderId={publicId}
        amount={new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(
          order.totalCents / 100,
        )}
        initialRole={order.direction === "in" ? "seller" : "buyer"}
        orderSummary={
          <ul className="grid gap-2 text-sm">
            {order.items.map((item, index) => (
              <li key={`${index}-${item.name}`} className="flex justify-between gap-3">
                <span>
                  {item.quantity} × {item.name}
                </span>
                <Amount cents={item.totalCents} />
              </li>
            ))}
          </ul>
        }
      />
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
  const fulfill = useMutation(api.orders.fulfill);
  const cancel = useMutation(api.orders.cancel);
  const markReturned = useMutation(api.orders.markDuplicatePaymentReturned);
  const deadlineElapsed = useDeadline(order.expiresAt);
  const status = deadlineElapsed && payable(order.status) ? "expired" : order.status;
  const settled = paid(status);
  const incoming = order.direction === "in";
  const business = order.business;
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
      <div className="panel space-y-2 text-center">
        <p className="text-sm font-semibold text-muted-foreground">{orderLabels[status]}</p>
        <Amount
          cents={order.totalCents}
          className={`block text-5xl ${settled && incoming ? "text-success" : ""}`}
        />
        <p className="text-sm text-muted-foreground">MXN</p>
        <p className="break-words">
          {business?.name ?? order.note ?? order.items[0]?.name ?? "Pago Cozi"}
        </p>
        <p className="text-sm text-muted-foreground">
          {order.counterpart.handle ? `@${order.counterpart.handle}` : order.counterpart.name}
        </p>
        <p className="text-sm text-muted-foreground">{dateTime(order.paidAt ?? order.createdAt)}</p>
        {payable(status) && order.expiresAt > 0 && (
          <p className="text-sm text-muted-foreground">Vence {dateTime(order.expiresAt)}</p>
        )}
      </div>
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
          <ShareRequest
            orderId={order.orderId}
            publicId={order.publicId}
            enabled={order.publicCheckout}
          />
          {order.splitRole !== "share" && (
            <SplitRequest
              orderId={order.orderId}
              totalCents={order.totalCents}
              split={order.splitRole === "parent"}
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
        canSplit={settled && !incoming && !order.billSplitId}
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
        {!business && order.counterpart.handle && (
          <Form
            className="stack"
            submit="Guardar contacto"
            variant="ghost"
            onSubmit={async () => {
              if (order.counterpart.handle) {
                await saveContact({ handle: order.counterpart.handle });
              }

              toast.success("Contacto guardado");
            }}
          />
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
}: {
  orderId: Id<"orders">;
  publicId: string;
  enabled: boolean;
}) {
  const enable = useMutation(api.p2p.enablePublicCheckout);
  const url = `${window.location.origin}/cobro/${publicId}`;
  const text = `Te mandé un cobro por Cozi. Págalo desde tu banco: ${url}`;

  if (!enabled) {
    return (
      <section className="panel stack">
        <h2 className="section-title">Comparte el cobro</h2>
        <p className="text-muted-foreground">
          Genera un enlace para que quien lo reciba pague desde su banco, sin cuenta de Cozi ni
          datos del pagador. Una vez activo, el enlace no se puede desactivar. Si ya mostraste un
          código o enviaste una solicitud de pago para este cobro, no puedes crear un enlace. Revisa
          el estado del pago antes de volver a cobrar el mismo importe.
        </p>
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
    </section>
  );
}
