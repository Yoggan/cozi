import type { api } from "@cozi/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Button, Spinner, Text, useToast } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";
import type { ViewStyle } from "react-native";

import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";

export type RequestProgress = NonNullable<
  FunctionReturnType<typeof api.requestSplit.getRequesterProgress>
>;

const shareLabels = {
  available: "Disponible",
  reserved: "Reservada",
  confirming: "Confirmando pago",
  paid: "Pagada",
  closed: "Sin cobrar",
} as const;

export function RequestCard({ style, children }: { style?: ViewStyle; children: React.ReactNode }) {
  return (
    <View className="mt-3 gap-3 rounded-2xl bg-surface p-4" style={style}>
      {children}
    </View>
  );
}

/** Runs `action` once per press: spinner while it runs, and a toast if it fails. */
export function ActionButton({
  label,
  fallback,
  disabled,
  variant,
  action,
}: {
  label: string;
  fallback: string;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger";
  action: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  async function press() {
    setBusy(true);

    try {
      await action();
    } catch (error) {
      toast.show({ variant: "danger", label: getErrorMessage(error, fallback) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant={variant} onPress={() => void press()} isDisabled={busy || disabled}>
      {busy ? <Spinner size="sm" color="default" /> : <Button.Label>{label}</Button.Label>}
    </Button>
  );
}

export function ShareList({ shares }: { shares: RequestProgress["shares"] }) {
  return (
    <View className="gap-2">
      {shares.map((share, index) => (
        <View key={index} className="flex-row justify-between">
          <Text className="text-sm font-medium text-foreground">
            {formatMxn(share.amountCents)}
          </Text>
          <Text className="text-sm text-muted">{shareLabels[share.status]}</Text>
        </View>
      ))}
    </View>
  );
}
