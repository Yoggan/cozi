import type { api } from "@cozi/backend/convex/_generated/api";
import { effectiveOrderStatus } from "@cozi/backend/convex/lib/expiry";
import type { FunctionReturnType } from "convex/server";
import { Icon } from "@/components/icon";
import { Text, useThemeColor } from "heroui-native";
import { Pressable, View } from "react-native";

import { formatMxn } from "@/lib/money";

import { useCoziGlassPalette } from "@/lib/cozi-glass-palette";
import { personalPaymentText } from "../../shared/payment-bubble";

export type ActivityItem = FunctionReturnType<typeof api.p2p.listActivity>[number];

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
  });
}

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function activityDisplay(item: ActivityItem, now = Date.now()) {
  const status = effectiveOrderStatus(item.status, item.expiresAt, now);
  const payment = personalPaymentText({ kind: item.kind, direction: item.direction, status });
  const pending = status === "draft" || status === "awaiting_payment";

  const dateLabel =
    pending || status === "expired"
      ? item.expiresAt > 0
        ? `${status === "expired" ? "Venció" : "Vence"} ${formatDateTime(item.expiresAt)}`
        : "Sin vencimiento"
      : formatDate(item.createdAt);

  return { payment, dateLabel };
}

export function ActivityRow({ item, onPress }: { item: ActivityItem; onPress: () => void }) {
  const palette = useCoziGlassPalette();
  const success = useThemeColor("success-soft-foreground");
  const counterpart = item.counterpartHandle ? `@${item.counterpartHandle}` : item.counterpartName;
  const { payment, dateLabel } = activityDisplay(item);
  const amount = formatMxn(item.amountCents);
  const title = counterpart ? `${payment.title} · ${counterpart}` : payment.title;
  const detail = [payment.status, item.note, dateLabel].filter(Boolean).join(" · ");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${amount}, ${detail}`}
      onPress={onPress}
      className="min-h-12 flex-row items-center gap-3 py-3"
    >
      <View
        className={`size-10 items-center justify-center rounded-full ${
          payment.received ? "bg-success-soft" : "bg-surface-secondary"
        }`}
      >
        <Icon
          name={item.direction === "in" ? "arrow-down" : "arrow-up"}
          size={18}
          color={payment.received ? success : palette.muted}
        />
      </View>
      <View className="flex-1">
        <Text className="text-sm font-semibold" style={{ color: palette.text }} numberOfLines={2}>
          {title}
        </Text>
        <Text
          className="mt-0.5 text-[13px] leading-[18px]"
          style={{ color: palette.muted }}
          numberOfLines={2}
        >
          {detail}
        </Text>
      </View>
      <Text
        className="max-w-[42%] text-sm font-semibold tabular-nums"
        style={{ color: payment.received ? success : palette.text }}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {payment.sign}
        {amount}
      </Text>
    </Pressable>
  );
}
