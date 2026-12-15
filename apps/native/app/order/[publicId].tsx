import { api } from "@cozi/backend/convex/_generated/api";
import type { OrderChannel, PaymentMethod } from "@cozi/backend/convex/schema";
import { useMutation, useQuery } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Button, Chip, Spinner, Text, useThemeColor, useToast } from "heroui-native";
import { Icon } from "@/components/icon";
import { Alert, Clipboard, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CodiPayment } from "@/components/codi-payment";
import { Container } from "@/components/container";
import { DuplicatePaymentNotice } from "@/components/duplicate-payment-notice";
import { BusinessOrderActivity, OrderRefund } from "@/components/order-refund";
import { PaymentHeader } from "@/components/payment-controls";
import { RequestSharing } from "@/components/request-sharing";
import { useAppTheme } from "@/contexts/app-theme-context";
import { getErrorMessage } from "@/lib/errors";
import { orderCodi } from "@/lib/order-codi";
import { formatMxn } from "@/lib/money";
import { firstParam } from "@/lib/search-params";
import { personalPaymentText } from "../../../shared/payment-bubble";
import {
  buyerOrderLabels,
  sellerOrderLabels,
  orderCustomerName,
} from "../../../shared/business-orders";
import { refundOutcome } from "../../../shared/refund-order";

const METHOD_LABELS: Record<PaymentMethod, string> = {
  codi_qr: "CoDi QR",
  codi_push: "CoDi push",
  payment_link: "Link de pago",
};

const CHANNEL_LABELS: Record<OrderChannel, string> = {
  pos: "Punto de venta",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  p2p: "Cozi",
};

type PendingAction = "saveContact" | "fulfill" | "cancel" | "openThread";

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function CopyReferenceButton({ publicId }: { publicId: string }) {
  const { toast } = useToast();
  const muted = useThemeColor("muted");

  return (
    <Button
      accessibilityLabel="Copiar referencia"
      variant="ghost"
      isIconOnly
      onPress={() => {
        Clipboard.setString(publicId);
        toast.show({ variant: "success", label: "Referencia copiada" });
      }}
    >
      <Icon name="copy-outline" size={18} color={muted} />
    </Button>
  );
}

export default function OrderScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ publicId: string }>();
  const publicId = firstParam(params.publicId);
  const orderArgs = publicId ? { publicId, supportsQrString: true } : "skip";
  const order = useQuery(api.p2p.getOrder, orderArgs);
  const businessOrder = useQuery(api.orders.getByPublicId, orderArgs);
  const saveContact = useMutation(api.contacts.save);
  const fulfillOrder = useMutation(api.orders.fulfill);
  const cancelOrder = useMutation(api.orders.cancel);
  const openOrderThread = useMutation(api.messages.getOrCreateOrderThread);

  const threadState = useQuery(
    api.messages.getOrderThreadState,
    publicId ? { orderPublicId: publicId } : "skip",
  );

  const isCounterpartSaved = useQuery(
    api.contacts.isSaved,
    order?.counterpartHandle ? { handle: order.counterpartHandle } : "skip",
  );

  const splitSourceOrderId =
    businessOrder &&
    businessOrder.direction === "out" &&
    !businessOrder.billSplitId &&
    !businessOrder.splitRole &&
    (businessOrder.status === "paid" || businessOrder.status === "fulfilled")
      ? businessOrder.orderId
      : null;

  const activeSplit = useQuery(
    api.splits.getBySourceOrder,
    splitSourceOrderId ? { sourceOrderId: splitSourceOrderId } : "skip",
  );

  const [displayNow] = useState(Date.now);

  const shared = useQuery(
    api.splits.getSharedForOrder,
    splitSourceOrderId ? { sourceOrderId: splitSourceOrderId, displayNow } : "skip",
  );

  const sharedSplit = shared?.split;

  const splitTotals = sharedSplit
    ? {
        collectedCents: sharedSplit.confirmedCents,
        requestedTotalCents: sharedSplit.requestedCents,
        paidParticipantCount: sharedSplit.confirmedCount,
        participantCount: sharedSplit.guestCount,
      }
    : activeSplit?.status === "cancelled"
      ? null
      : activeSplit;

  const { toast } = useToast();
  const insets = useSafeAreaInsets();
  const { isImmersive, baseColor, cardColor, cardBorder } = useAppTheme();
  const success = useThemeColor("success");
  const muted = useThemeColor("muted");
  // One action at a time: cancelling and fulfilling both change the same order.
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const header = (
    <View style={{ paddingTop: insets.top + 8 }}>
      <PaymentHeader
        title={businessOrder && businessOrder.channel !== "p2p" ? "Detalle del pedido" : "Pago"}
        onBack={() => router.back()}
      />
    </View>
  );

  const immersiveCard = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  async function handleFulfillBusinessOrder() {
    if (!businessOrder || businessOrder.channel === "p2p") {
      return;
    }

    setPendingAction("fulfill");

    try {
      await fulfillOrder({ orderId: businessOrder.orderId });
      toast.show({ variant: "success", label: "Pedido completado" });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos completar el pedido"),
      });
    } finally {
      setPendingAction(null);
    }
  }

  function confirmCancelBusinessOrder() {
    if (!businessOrder || businessOrder.channel === "p2p") {
      return;
    }

    Alert.alert("Cancelar pedido", "El cliente ya no podrá pagar este pedido.", [
      { text: "Volver", style: "cancel" },
      {
        text: "Cancelar pedido",
        style: "destructive",
        onPress: () => {
          setPendingAction("cancel");
          void cancelOrder({ orderId: businessOrder.orderId })
            .then(() => toast.show({ variant: "success", label: "Pedido cancelado" }))
            .catch((error: unknown) =>
              toast.show({
                variant: "danger",
                label: getErrorMessage(error, "No pudimos cancelar el pedido"),
              }),
            )
            .finally(() => setPendingAction(null));
        },
      },
    ]);
  }

  if (businessOrder === undefined) {
    return (
      <View
        className="flex-1 items-center justify-center bg-background"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Spinner />
      </View>
    );
  }

  if (businessOrder && businessOrder.channel !== "p2p") {
    const businessPaid = businessOrder.status === "paid" || businessOrder.status === "fulfilled";
    const businessFulfilled = businessOrder.status === "fulfilled";
    const businessCancelled = businessOrder.status === "cancelled";
    const businessExpired = businessOrder.status === "expired";
    const hasSettlementException = Boolean(businessOrder.settlementException);
    const isBusinessSeller = businessOrder.direction === "in";
    const canFulfill = isBusinessSeller && businessOrder.status === "paid";

    const canCancel =
      isBusinessSeller &&
      !hasSettlementException &&
      (businessOrder.status === "draft" || businessOrder.status === "awaiting_payment");

    const businessCodi = orderCodi(businessOrder, isBusinessSeller);

    const customer = orderCustomerName(businessOrder.customer, businessOrder.channel);
    const refund = refundOutcome(businessOrder.financialStatus);
    const received = isBusinessSeller && businessPaid && !refund;

    const statusLabel = (isBusinessSeller ? sellerOrderLabels : buyerOrderLabels)[
      businessOrder.status
    ];

    return (
      <Container className="px-5">
        {header}
        <View className="items-center pb-8 pt-6">
          <View
            className={`h-16 w-16 items-center justify-center rounded-full ${
              received ? "bg-success-soft" : "bg-surface-secondary"
            }`}
          >
            <Icon
              name={businessPaid ? "checkmark" : "storefront-outline"}
              size={30}
              color={received ? success : muted}
            />
          </View>
          <Text className="mt-4 text-sm text-muted">
            {businessOrder.business?.name ?? "Pedido del negocio"}
          </Text>
          <View className="flex-row items-center">
            <Text className="shrink text-center text-base font-semibold text-foreground">
              Pedido {businessOrder.publicId}
            </Text>
            <CopyReferenceButton publicId={businessOrder.publicId} />
          </View>
          <Text className="mt-2 text-sm text-muted">
            {businessPaid ? "Pago original" : "Total del pedido"}
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            className="mt-1 text-5xl font-bold tracking-tight tabular-nums text-foreground"
          >
            {formatMxn(businessOrder.totalCents)}
          </Text>
          <Chip
            size="sm"
            variant="soft"
            color={
              received
                ? "success"
                : businessPaid || businessCancelled || businessExpired
                  ? "default"
                  : "warning"
            }
            className="mt-3 self-center"
          >
            <Chip.Label>{statusLabel}</Chip.Label>
          </Chip>
          {refund && <Text className="mt-2 text-center text-sm text-foreground">{refund}</Text>}
        </View>

        <View className="gap-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
          <View className="flex-row justify-between gap-4">
            <Text className="text-sm text-muted">Cliente</Text>
            <Text className="flex-1 text-right text-sm font-medium text-foreground">
              {customer}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-sm text-muted">Canal</Text>
            <Text className="text-sm font-medium text-foreground">
              {CHANNEL_LABELS[businessOrder.channel] ?? businessOrder.channel}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-sm text-muted">Creado</Text>
            <Text className="text-sm font-medium text-foreground">
              {formatDate(businessOrder.createdAt)}
            </Text>
          </View>
          {!businessPaid ? (
            <View className="flex-row justify-between">
              <Text className="text-sm text-muted">{businessExpired ? "Venció" : "Vence"}</Text>
              <Text className="text-sm font-medium text-foreground">
                {businessOrder.expiresAt ? formatDate(businessOrder.expiresAt) : "Sin vencimiento"}
              </Text>
            </View>
          ) : null}
          {businessOrder.payment ? (
            <View className="flex-row justify-between">
              <Text className="text-sm text-muted">Método</Text>
              <Text className="text-sm font-medium text-foreground">
                {METHOD_LABELS[businessOrder.payment.method] ?? businessOrder.payment.method}
              </Text>
            </View>
          ) : null}
          {businessOrder.paidAt ? (
            <View className="flex-row justify-between">
              <Text className="text-sm text-muted">Pagado</Text>
              <Text className="text-sm font-medium text-foreground">
                {formatDate(businessOrder.paidAt)}
              </Text>
            </View>
          ) : null}
        </View>

        <OrderRefund key={businessOrder.publicId} order={businessOrder} />
        <BusinessOrderActivity order={businessOrder} />

        <View className="mt-3 gap-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
          <Text className="text-sm font-semibold text-foreground">Artículos</Text>
          <View className="gap-3">
            {businessOrder.items.map((item, index) => (
              <View
                key={`${item.name}-${index}`}
                className="flex-row items-start justify-between gap-3"
              >
                <View className="flex-1">
                  <Text className="text-sm font-medium text-foreground">
                    {item.quantity > 1 ? `${item.quantity} × ` : ""}
                    {item.name}
                  </Text>
                  {item.note ? (
                    <Text className="mt-0.5 text-xs text-muted">{item.note}</Text>
                  ) : null}
                </View>
                <Text className="text-sm font-medium text-foreground">
                  {formatMxn(item.totalCents)}
                </Text>
              </View>
            ))}
          </View>
          <View className="gap-2 border-t border-border pt-3">
            <View className="flex-row justify-between">
              <Text className="text-sm text-muted">Subtotal</Text>
              <Text className="text-sm font-medium text-foreground">
                {formatMxn(businessOrder.subtotalCents)}
              </Text>
            </View>
            {businessOrder.discountCents > 0 ? (
              <View className="flex-row justify-between">
                <Text className="text-sm text-muted">Descuento</Text>
                <Text className="text-sm font-medium text-success-soft-foreground">
                  -{formatMxn(businessOrder.discountCents)}
                </Text>
              </View>
            ) : null}
            {businessOrder.tipCents > 0 ? (
              <View className="flex-row justify-between">
                <Text className="text-sm text-muted">Propina</Text>
                <Text className="text-sm font-medium text-foreground">
                  {formatMxn(businessOrder.tipCents)}
                </Text>
              </View>
            ) : null}
            <View className="flex-row justify-between">
              <Text className="text-sm font-semibold text-foreground">Total</Text>
              <Text className="text-base font-semibold text-foreground">
                {formatMxn(businessOrder.totalCents)}
              </Text>
            </View>
          </View>
        </View>

        {businessOrder.note ? (
          <View className="mt-3 gap-1 rounded-2xl bg-surface p-4" style={immersiveCard}>
            <Text className="text-sm font-semibold text-foreground">Nota</Text>
            <Text className="text-sm text-muted">{businessOrder.note}</Text>
          </View>
        ) : null}

        {hasSettlementException ? (
          <View className="mt-6 gap-2 rounded-2xl bg-surface p-4" style={immersiveCard}>
            <Chip size="sm" variant="soft" color="warning" className="self-start">
              <Chip.Label>Requiere revisión</Chip.Label>
            </Chip>
            <Text className="text-sm font-semibold text-foreground">
              Pago confirmado después de liberar inventario
            </Text>
            <Text className="text-xs leading-5 text-muted">
              Pey confirmó este pago tras vencer o liberar la reserva. Revisa el inventario antes de
              entregar o reembolsar y no generes otro cobro.
            </Text>
          </View>
        ) : businessExpired && businessCodi.kind === "confirming" ? (
          <View className="mt-6">
            <CodiPayment orderId={businessOrder.orderId} state={businessCodi} />
          </View>
        ) : businessExpired ? (
          <View className="mt-6 gap-3">
            <View className="rounded-2xl bg-surface p-4" style={immersiveCard}>
              <Text className="text-center text-sm text-muted">
                {businessCodi.kind === "charge"
                  ? "Este pedido venció. Renueva el cobro para seguir cobrando."
                  : isBusinessSeller
                    ? "Este pedido venció. Crea un pedido nuevo para volver a cobrar."
                    : "Este pedido venció. Pide al negocio que lo renueve."}
              </Text>
            </View>
            {businessCodi.kind === "charge" ? (
              <CodiPayment orderId={businessOrder.orderId} state={businessCodi} />
            ) : null}
          </View>
        ) : businessCodi.kind !== "closed" ? (
          <View className="mt-6">
            <CodiPayment
              orderId={businessOrder.orderId}
              state={businessCodi}
              isPayer={!isBusinessSeller}
              canScan={businessOrder.canScan}
            />
          </View>
        ) : null}

        {canFulfill ? (
          <Button
            className="mt-3"
            onPress={handleFulfillBusinessOrder}
            isDisabled={pendingAction !== null}
          >
            {pendingAction === "fulfill" ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Marcar como completado</Button.Label>
            )}
          </Button>
        ) : null}

        {canCancel ? (
          <Button
            className="mt-3"
            variant="secondary"
            onPress={confirmCancelBusinessOrder}
            isDisabled={pendingAction !== null}
          >
            {pendingAction === "cancel" ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Cancelar pedido</Button.Label>
            )}
          </Button>
        ) : null}

        {businessFulfilled ? (
          <View className="mt-6 items-center rounded-2xl bg-success-soft p-4">
            <Text className="text-center text-sm font-medium text-success-soft-foreground">
              Pedido completado.
            </Text>
          </View>
        ) : businessPaid && businessOrder.financialStatus === "paid" && isBusinessSeller ? (
          <View className="mt-6 items-center rounded-2xl bg-success-soft p-4">
            <Text className="text-center text-sm font-medium text-success-soft-foreground">
              Pago recibido. Marca el pedido como completado cuando lo entregues.
            </Text>
          </View>
        ) : businessCancelled || businessOrder.status === "expired" ? (
          <View className="mt-6 items-center rounded-2xl bg-surface-secondary p-4">
            <Text className="text-center text-sm text-muted">
              {businessCancelled ? "Este pedido fue cancelado." : "Este pedido venció."}
            </Text>
          </View>
        ) : null}

        <DuplicatePaymentNotice
          payments={businessOrder.duplicatePayments}
          isSeller={isBusinessSeller}
          counterpart={isBusinessSeller ? customer : (businessOrder.business?.name ?? "el negocio")}
          style={immersiveCard}
        />

        {businessPaid && !isBusinessSeller && splitSourceOrderId ? (
          <View className="mt-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
            {splitTotals ? (
              <>
                <Text className="text-sm font-semibold text-foreground">Cuenta dividida</Text>
                <Text className="mt-1 text-xs leading-5 text-muted">
                  Cobrado {formatMxn(splitTotals.collectedCents)} de{" "}
                  {formatMxn(splitTotals.requestedTotalCents)} · {splitTotals.paidParticipantCount}/
                  {splitTotals.participantCount} participantes
                </Text>
                <Button
                  className="mt-3"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: "/split",
                      params: { publicId: businessOrder.publicId },
                    })
                  }
                >
                  <Button.Label>Ver división</Button.Label>
                </Button>
              </>
            ) : splitTotals === null && shared !== undefined ? (
              <>
                <Text className="text-sm font-semibold text-foreground">
                  ¿Compartimos la cuenta?
                </Text>
                <Text className="mt-1 text-xs leading-5 text-muted">
                  Reparte el total y comparte un enlace o cobra a tus contactos en Cozi.
                </Text>
                <Button
                  className="mt-3"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: "/split",
                      params: { publicId: businessOrder.publicId },
                    })
                  }
                >
                  <Button.Label>Dividir cuenta</Button.Label>
                </Button>
              </>
            ) : null}
          </View>
        ) : null}

        {threadState?.canMessage ? (
          <View className="mt-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
            <Text className="text-sm font-semibold text-foreground">¿Dudas con este pedido?</Text>
            <Text className="mt-1 text-xs leading-5 text-muted">
              Escríbele a{" "}
              {isBusinessSeller ? customer : (businessOrder.business?.name ?? "el negocio")} desde
              Cozi.
            </Text>
            <Button
              className="mt-3"
              variant="secondary"
              onPress={() => handleOpenThread(businessOrder.publicId)}
              isDisabled={pendingAction !== null}
            >
              {pendingAction === "openThread" ? (
                <Spinner size="sm" color="default" />
              ) : (
                <Button.Label>Mensaje</Button.Label>
              )}
            </Button>
          </View>
        ) : null}

        <Text className="mt-5 pb-6 text-center text-xs text-muted">
          Los pagos se procesan con CoDi. Cozi nunca guarda tu CLABE completa.
        </Text>
      </Container>
    );
  }

  if (order === undefined) {
    return (
      <View
        className="flex-1 items-center justify-center bg-background"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Spinner />
      </View>
    );
  }

  if (order === null) {
    return (
      <View
        className="flex-1 items-center justify-center gap-3 bg-background px-8"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Icon name="receipt-outline" size={32} color={muted} />
        <Text className="text-center text-lg font-semibold text-foreground">
          Pago no encontrado
        </Text>
        <Text className="text-center text-sm text-muted">
          Este link no existe o no tienes acceso a él.
        </Text>
      </View>
    );
  }

  const current = order;
  const isPaid = current.status === "paid" || current.status === "fulfilled";
  const isExpired = current.status === "expired";
  const isIncoming = current.direction === "in";
  const isRequest = current.kind === "request";
  const personalCodi = orderCodi(current, isIncoming && isRequest);

  const counterpart = current.counterpartHandle
    ? `@${current.counterpartHandle}`
    : current.counterpartName;

  const payment = personalPaymentText({ ...current, codi: personalCodi.kind });
  const settling = personalCodi.kind === "active" || personalCodi.kind === "confirming";
  const closed = (isExpired || current.status === "cancelled") && !settling;

  async function handleSaveCounterpart() {
    if (!current.counterpartHandle || isCounterpartSaved || pendingAction !== null) {
      return;
    }

    setPendingAction("saveContact");

    try {
      await saveContact({ handle: current.counterpartHandle });
      toast.show({ variant: "success", label: "Contacto guardado" });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos guardar el contacto"),
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleOpenThread(orderPublicId: string) {
    setPendingAction("openThread");

    try {
      const { threadId } = await openOrderThread({ orderPublicId });
      router.push({ pathname: "/messages/[threadId]", params: { threadId } });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos abrir la conversación"),
      });
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <Container className="px-5">
      {header}
      <View className="items-center pb-8 pt-6">
        <View
          className={`h-16 w-16 items-center justify-center rounded-full ${
            payment.received ? "bg-success-soft" : "bg-surface-secondary"
          }`}
        >
          <Icon
            name={isPaid ? "checkmark" : closed ? "close" : "time-outline"}
            size={30}
            color={payment.received ? success : muted}
          />
        </View>
        <Text className="mt-4 text-center text-sm text-muted">
          {payment.title} · {counterpart}
        </Text>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          className={`mt-1 text-5xl font-bold tracking-tight tabular-nums ${payment.received ? "text-success-soft-foreground" : "text-foreground"}`}
        >
          {formatMxn(order.amountCents)}
        </Text>
        <Chip
          size="sm"
          variant="soft"
          color={payment.received ? "success" : closed || isPaid ? "default" : "warning"}
          className="mt-3 self-center"
        >
          <Chip.Label>{payment.status}</Chip.Label>
        </Chip>
      </View>

      <View className="gap-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
        <View className="flex-row justify-between">
          <Text className="text-sm text-muted">Concepto</Text>
          <Text className="max-w-[60%] text-right text-sm font-medium text-foreground">
            {order.note}
          </Text>
        </View>
        <View className="flex-row items-center justify-between gap-4">
          <Text className="text-sm text-muted">Referencia</Text>
          <View className="shrink flex-row items-center">
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              accessibilityLabel={`Referencia ${order.publicId}`}
              className="shrink text-right text-sm font-medium text-foreground"
            >
              {order.publicId}
            </Text>
            <CopyReferenceButton publicId={order.publicId} />
          </View>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-sm text-muted">Creado</Text>
          <Text className="text-sm font-medium text-foreground">{formatDate(order.createdAt)}</Text>
        </View>
        {!isPaid && current.status !== "cancelled" ? (
          <View className="flex-row justify-between">
            <Text className="text-sm text-muted">{isExpired ? "Venció" : "Vence"}</Text>
            <Text className="text-sm font-medium text-foreground">
              {order.expiresAt ? formatDate(order.expiresAt) : "Sin vencimiento"}
            </Text>
          </View>
        ) : null}
        {order.payment ? (
          <View className="flex-row justify-between">
            <Text className="text-sm text-muted">Método</Text>
            <Text className="text-sm font-medium text-foreground">
              {METHOD_LABELS[order.payment.method] ?? order.payment.method}
            </Text>
          </View>
        ) : null}
        {order.paidAt ? (
          <View className="flex-row justify-between">
            <Text className="text-sm text-muted">Pagado</Text>
            <Text className="text-sm font-medium text-foreground">{formatDate(order.paidAt)}</Text>
          </View>
        ) : null}
      </View>

      {businessOrder ? <RequestSharing order={businessOrder} cardStyle={immersiveCard} /> : null}

      {isPaid ? (
        <View
          className={`mt-6 items-center rounded-2xl p-4 ${isIncoming ? "bg-success-soft" : "bg-surface"}`}
        >
          <Text
            className={`text-center text-sm font-medium ${isIncoming ? "text-success-soft-foreground" : "text-foreground"}`}
          >
            {isIncoming
              ? "Pago confirmado. Revisa el depósito en tu cuenta."
              : "Tu pago se completó."}
          </Text>
        </View>
      ) : businessOrder?.splitRole ? null : (
        <View className="mt-6 gap-3">
          {isExpired && personalCodi.kind === "confirming" ? (
            <CodiPayment orderId={current.orderId} state={personalCodi} />
          ) : isExpired ? (
            <>
              <View className="rounded-2xl bg-surface p-4" style={immersiveCard}>
                <Text className="text-center text-sm text-muted">
                  {personalCodi.kind === "charge"
                    ? "Este cobro venció. Renueva el cobro para seguir cobrando."
                    : isIncoming
                      ? "Este cobro venció. Crea un cobro nuevo para volver a cobrar."
                      : "Este cobro venció. Pide a quien te cobró que lo renueve."}
                </Text>
              </View>
              {personalCodi.kind === "charge" ? (
                <CodiPayment orderId={current.orderId} state={personalCodi} />
              ) : null}
            </>
          ) : (!isIncoming || isRequest) && personalCodi.kind !== "closed" ? (
            <CodiPayment orderId={current.orderId} state={personalCodi} isPayer={!isIncoming} />
          ) : isIncoming && !isRequest && current.status !== "cancelled" ? (
            <View className="rounded-2xl bg-surface p-4" style={immersiveCard}>
              <Text className="text-center text-sm text-muted">
                El envío está pendiente. Verás la confirmación aquí cuando se complete.
              </Text>
            </View>
          ) : null}
        </View>
      )}

      {businessOrder ? (
        <DuplicatePaymentNotice
          payments={businessOrder.duplicatePayments}
          isSeller={isIncoming}
          counterpart={counterpart}
          style={immersiveCard}
        />
      ) : null}

      {threadState?.canMessage ? (
        <View className="mt-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
          <Text className="text-sm font-semibold text-foreground">¿Dudas sobre este pago?</Text>
          <Text className="mt-1 text-xs leading-5 text-muted">
            Escríbele a {counterpart} desde Cozi.
          </Text>
          <Button
            className="mt-3"
            variant="secondary"
            onPress={() => handleOpenThread(current.publicId)}
            isDisabled={pendingAction !== null}
          >
            {pendingAction === "openThread" ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Mensaje</Button.Label>
            )}
          </Button>
        </View>
      ) : null}

      {isPaid && !isIncoming && splitSourceOrderId ? (
        <View className="mt-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
          {splitTotals ? (
            <>
              <Text className="text-sm font-semibold text-foreground">Cuenta dividida</Text>
              <Text className="mt-1 text-xs leading-5 text-muted">
                Cobrado {formatMxn(splitTotals.collectedCents)} de{" "}
                {formatMxn(splitTotals.requestedTotalCents)} · {splitTotals.paidParticipantCount}/
                {splitTotals.participantCount} participantes
              </Text>
              <Button
                className="mt-3"
                variant="secondary"
                onPress={() =>
                  router.push({
                    pathname: "/split",
                    params: { publicId: current.publicId },
                  })
                }
              >
                <Button.Label>Ver división</Button.Label>
              </Button>
            </>
          ) : splitTotals === null && shared !== undefined ? (
            <>
              <Text className="text-sm font-semibold text-foreground">¿Compartimos la cuenta?</Text>
              <Text className="mt-1 text-xs leading-5 text-muted">
                Reparte el total y comparte un enlace o cobra a tus contactos en Cozi.
              </Text>
              <Button
                className="mt-3"
                variant="secondary"
                onPress={() =>
                  router.push({
                    pathname: "/split",
                    params: { publicId: current.publicId },
                  })
                }
              >
                <Button.Label>Dividir cuenta</Button.Label>
              </Button>
            </>
          ) : null}
        </View>
      ) : null}

      {isPaid && current.counterpartHandle && !isCounterpartSaved ? (
        <View className="mt-3 rounded-2xl bg-surface p-4" style={immersiveCard}>
          <Text className="text-sm font-semibold text-foreground">¿Guardar a {counterpart}?</Text>
          <Text className="mt-1 text-xs leading-5 text-muted">
            Para enviarle o cobrarle más rápido la próxima vez.
          </Text>
          <Button
            className="mt-3"
            variant="secondary"
            onPress={handleSaveCounterpart}
            isDisabled={pendingAction !== null}
          >
            {pendingAction === "saveContact" ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Guardar contacto</Button.Label>
            )}
          </Button>
        </View>
      ) : null}

      <Text className="mt-5 pb-6 text-center text-xs text-muted">
        Los pagos se procesan con CoDi. Cozi nunca guarda tu CLABE completa.
      </Text>
    </Container>
  );
}
