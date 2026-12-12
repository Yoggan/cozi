import { api } from "@cozi/backend/convex/_generated/api";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import type { InvoiceStatus } from "@cozi/backend/convex/schema";
import { useAction, useQuery } from "convex/react";
import { Image } from "expo-image";
import { Button, Chip, cn, Spinner, Text, useThemeColor, useToast } from "heroui-native";
import qrcode from "qrcode-generator";
import { useMemo, useState } from "react";
import { View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";

import { Container } from "@/components/container";
import { Icon } from "@/components/icon";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { formatMxn } from "@/lib/money";

const STATUS_LABELS: Record<InvoiceStatus, string> = {
  pending: "Por pagar",
  paid: "Pagada",
  overdue: "Vencida",
  void: "Anulada",
};

const STATUS_CHIP: Record<InvoiceStatus, "success" | "warning" | "default"> = {
  pending: "warning",
  // Vencida no es un error: la factura sigue pagable y el negocio sigue vendiendo.
  overdue: "warning",
  paid: "success",
  void: "default",
};

function monthLabel(periodKey: string) {
  const [year, month] = periodKey.split("-").map(Number);

  return new Intl.DateTimeFormat("es-MX", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function dayLabel(timestamp: number) {
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" }).format(timestamp);
}

export default function BusinessBillingScreen() {
  const profile = useProfile();
  const business = profile.business;
  const { toast } = useToast();
  const { accent, isImmersive, cardColor, cardBorder } = useAppTheme();
  const muted = useThemeColor("muted");
  const createInvoiceCharge = useAction(api.billing.actions.createInvoiceCharge);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);
  const [pending, setPending] = useState<"qr" | "push" | "refresh" | null>(null);

  const billing = useQuery(
    api.billing.invoices.getBusinessBilling,
    business ? { businessId: business._id, supportsQrString: true } : "skip",
  );

  const qrString = billing?.activeCharge?.qrString;
  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;

  if (!business) {
    return (
      <Container className="px-4 pt-4">
        <Text className="text-sm text-muted" style={textSecondary}>
          Crea tu negocio para ver tu cobro mensual.
        </Text>
      </Container>
    );
  }

  if (!billing) {
    return (
      <Container className="px-4 pt-4">
        <View className="items-center py-10">
          <Spinner accessibilityLabel="Cargando el cobro mensual" color="default" />
        </View>
      </Container>
    );
  }

  if (!billing.enabled) {
    return (
      <Container className="px-4 pt-4">
        <Text className="text-sm text-muted" style={textSecondary}>
          El cobro mensual todavía no está activo. Tus ventas y tus envíos no tienen costo.
        </Text>
      </Container>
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

  async function run(
    kind: "qr" | "push" | "refresh",
    action: () => Promise<void>,
    fallback: string,
  ) {
    setPending(kind);

    try {
      await action();
    } catch (error) {
      toast.show({
        variant: "danger",
        label: error instanceof Error ? error.message : fallback,
      });
    } finally {
      setPending(null);
    }
  }

  return (
    <Container className="px-4 pt-4">
      <Animated.View
        entering={FadeInDown.duration(220)}
        className={cn("flex-row items-center gap-4 rounded-3xl p-5", !isImmersive && "bg-surface")}
        style={glass}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: accent.softHex,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="receipt" size={22} color={accent.hex} />
        </View>
        <View className="flex-1">
          <Text className="text-lg font-semibold text-foreground" style={textPrimary}>
            Cobro mensual
          </Text>
          <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
            $1 por pedido después de los primeros 30 · tope $199
          </Text>
        </View>
      </Animated.View>

      <Animated.View
        entering={FadeInDown.duration(220).delay(30)}
        className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
        style={glass}
      >
        <View>
          <Text className="text-base font-semibold text-foreground" style={textPrimary}>
            {monthLabel(usage.periodKey)}
          </Text>
          <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
            Horario de Hermosillo · IVA incluido
          </Text>
        </View>
        <View className="flex-row gap-3">
          <View className="flex-1">
            <Text className="text-xs text-muted" style={textSecondary}>
              Pedidos cobrados
            </Text>
            <Text
              className="text-xl font-semibold tabular-nums text-foreground"
              style={textPrimary}
            >
              {usage.paidOrderCount}
              {usage.capped ? "+" : ""}
            </Text>
          </View>
          <View className="flex-1">
            <Text className="text-xs text-muted" style={textSecondary}>
              Incluidos sin costo
            </Text>
            <Text
              className="text-xl font-semibold tabular-nums text-foreground"
              style={textPrimary}
            >
              {usage.freeOrderCount}
            </Text>
          </View>
          <View className="flex-1">
            <Text className="text-xs text-muted" style={textSecondary}>
              Con costo
            </Text>
            <Text
              className="text-xl font-semibold tabular-nums text-foreground"
              style={textPrimary}
            >
              {usage.billableOrderCount}
            </Text>
          </View>
        </View>
        <Text className="text-sm text-muted tabular-nums" style={textSecondary}>
          Estimado de {monthLabel(usage.periodKey)}: {formatMxn(usage.estimatedAmountCents)}. Te
          facturamos al cerrar el mes, por lo vendido.
        </Text>
      </Animated.View>

      {unpaid ? (
        <Animated.View
          entering={FadeInDown.duration(220).delay(60)}
          className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
          style={glass}
        >
          <View className="flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <Text className="text-base font-semibold text-foreground" style={textPrimary}>
                Factura de {monthLabel(unpaid.periodKey)}
              </Text>
              <Text className="mt-0.5 text-sm text-muted tabular-nums" style={textSecondary}>
                {formatMxn(unpaid.amountCents)} · vence {dayLabel(unpaid.dueAt)}
              </Text>
            </View>
            <Chip size="sm" variant="soft" color={STATUS_CHIP[unpaid.status]}>
              <Chip.Label>{STATUS_LABELS[unpaid.status]}</Chip.Label>
            </Chip>
          </View>

          {qrImageUrl ? (
            <View className="items-center gap-2">
              <Image
                source={qrImageUrl}
                accessibilityLabel="Código QR de CoDi para pagar la factura"
                style={{ width: 200, height: 200, borderRadius: 12, backgroundColor: "white" }}
              />
              <Text className="text-center text-xs text-muted" style={textSecondary}>
                Escanea el código desde tu app bancaria.
              </Text>
            </View>
          ) : null}

          {pushActive ? (
            <Text className="text-xs text-muted" style={textSecondary}>
              Ya enviamos el cobro a tu celular. Confírmalo en tu app bancaria o espera a que
              termine para generar un QR.
            </Text>
          ) : null}
          <Button
            accessibilityState={{ busy: pending === "qr" }}
            isDisabled={pending !== null || pushActive}
            onPress={() =>
              run(
                "qr",
                async () => {
                  const created = await createInvoiceCharge({
                    invoiceId: unpaid.invoiceId,
                    supportsQrString: true,
                    method: "qr",
                  });

                  toast.show({
                    variant: "success",
                    label:
                      created.method === "codi_qr"
                        ? "Cobro listo para escanear"
                        : "Ya hay un cobro enviado a tu celular",
                  });
                },
                "No pudimos generar el cobro",
              )
            }
          >
            {pending === "qr" ? <Spinner size="sm" color="default" /> : null}
            <Button.Label>Pagar con QR</Button.Label>
          </Button>
          <Button
            variant="secondary"
            accessibilityState={{ busy: pending === "push" }}
            isDisabled={pending !== null || qrActive}
            onPress={() =>
              run(
                "push",
                async () => {
                  const created = await createInvoiceCharge({
                    invoiceId: unpaid.invoiceId,
                    supportsQrString: true,
                    method: "push",
                  });

                  toast.show({
                    variant: "success",
                    label:
                      created.method === "codi_push"
                        ? "Te enviamos el cobro a tu celular"
                        : "Ya hay un QR vigente para esta factura",
                  });
                },
                "No pudimos enviar el cobro",
              )
            }
          >
            {pending === "push" ? <Spinner size="sm" color="default" /> : null}
            <Button.Label>Enviar a mi celular</Button.Label>
          </Button>
          {charge ? (
            <Button
              variant="ghost"
              accessibilityState={{ busy: pending === "refresh" }}
              isDisabled={pending !== null}
              onPress={() =>
                run(
                  "refresh",
                  async () => {
                    const result = await refreshPayment({ paymentId: charge.paymentId });

                    toast.show({
                      label:
                        result.status === "succeeded"
                          ? "Factura pagada"
                          : "El cobro sigue pendiente",
                    });
                  },
                  "No pudimos revisar el cobro",
                )
              }
            >
              {pending === "refresh" ? <Spinner size="sm" color="default" /> : null}
              <Button.Label>Ya pagué</Button.Label>
            </Button>
          ) : null}
          {unpaid.lastChargeError ? (
            <Text className="text-xs text-muted" style={textSecondary}>
              El último intento de cobro no se completó. Puedes reintentarlo sin pausar tus ventas.
            </Text>
          ) : null}
        </Animated.View>
      ) : null}

      <Animated.View
        entering={FadeInDown.duration(220).delay(90)}
        className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
        style={glass}
      >
        <Text className="text-base font-semibold text-foreground" style={textPrimary}>
          Facturas
        </Text>
        {invoices.length === 0 ? (
          <Text className="text-sm text-muted" style={textSecondary}>
            Aún no tienes facturas. La primera llega cuando cierres un mes con más de 30 pedidos.
          </Text>
        ) : (
          invoices.map((invoice) => (
            <View key={invoice.invoiceId} className="gap-1 border-b border-border-subtle pb-3">
              <View className="flex-row items-center justify-between gap-3">
                <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
                  {monthLabel(invoice.periodKey)}
                </Text>
                <Text
                  className="text-sm font-semibold text-foreground tabular-nums"
                  style={textPrimary}
                >
                  {formatMxn(invoice.amountCents)}
                </Text>
              </View>
              <View className="flex-row items-center justify-between gap-3">
                <Text className="flex-1 text-xs text-muted tabular-nums" style={textSecondary}>
                  {invoice.billableOrderCount} con costo · {invoice.number}
                </Text>
                <Chip size="sm" variant="soft" color={STATUS_CHIP[invoice.status]}>
                  <Chip.Label>
                    {STATUS_LABELS[invoice.status]}
                    {invoice.paidAt ? ` · ${dayLabel(invoice.paidAt)}` : ""}
                  </Chip.Label>
                </Chip>
              </View>
            </View>
          ))
        )}
      </Animated.View>

      <View
        className={cn(
          "mt-4 flex-row items-start gap-2 rounded-2xl px-4 py-3",
          !isImmersive && "bg-surface",
        )}
        style={glass}
      >
        <Icon name="information-circle-outline" size={16} color={muted} />
        <Text className="flex-1 text-xs leading-5 text-muted" style={textSecondary}>
          Los envíos entre personas siguen siendo gratis. Una factura pendiente no bloquea tus
          ventas. La factura fiscal (CFDI) todavía no está disponible.
        </Text>
      </View>
    </Container>
  );
}
