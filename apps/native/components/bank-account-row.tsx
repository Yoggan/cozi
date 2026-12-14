import { Icon } from "@/components/icon";
import { Pressable, Text, View } from "react-native";

import { usePaymentTheme } from "@/components/payment-controls";
import {
  bankAccountActionLabel,
  bankAccountBadge,
  bankAccountState,
  bankAccountStatusLine,
} from "@/lib/bank-account-state";
import type { BankAccountTone, BankAccountView } from "@/lib/bank-account-state";

type ToneColors = {
  fill: string;
  border: string;
  text: string;
};

function toneColors(theme: ReturnType<typeof usePaymentTheme>, tone: BankAccountTone): ToneColors {
  switch (tone) {
    case "success":
      return { fill: theme.successFill, border: theme.successBorder, text: theme.successText };
    case "warning":
      return { fill: theme.warningFill, border: theme.warningBorder, text: theme.warningText };
    case "danger":
      return { fill: theme.dangerFill, border: theme.dangerBorder, text: theme.dangerText };
    case "default":
      return { fill: theme.pillFill, border: theme.pillBorder, text: theme.textMuted };
  }
}

/**
 * Fila compartida de una cuenta bancaria: estado de comprobación, activación, cuenta
 * quitada o congelada, con la única acción válida para ese estado.
 */
export function BankAccountRow({
  account,
  onPress,
}: {
  account: BankAccountView;
  onPress?: () => void;
}) {
  const theme = usePaymentTheme();
  const state = bankAccountState(account);
  const badge = bankAccountBadge(account);
  const action = onPress ? bankAccountActionLabel(account) : null;

  const tone = action ? (state === "rejected" ? "danger" : "warning") : badge.tone;

  const colors = toneColors(theme, tone);
  const warning = state === "checking" || state === "rejected";

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 12,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.pillFill,
        }}
      >
        <Icon name="card-outline" size={18} color={theme.icon} />
      </View>

      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.text, fontSize: 14, fontWeight: "600" }}>
          {account.institution ?? (account.accountType === "clabe" ? "CLABE" : "Tarjeta")} ·{" "}
          {account.accountNumberMasked}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>
          {account.holderName}
        </Text>
        <Text
          style={{
            color: warning ? colors.text : theme.textMuted,
            fontSize: 12,
            fontWeight: warning ? "600" : "400",
            marginTop: 2,
          }}
        >
          {bankAccountStatusLine(account)}
        </Text>
      </View>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.fill,
          paddingHorizontal: 10,
          paddingVertical: 5,
        }}
      >
        <Text style={{ color: colors.text, fontSize: 11, fontWeight: "600" }}>
          {action ?? badge.label}
        </Text>
        {onPress ? <Icon name="chevron-forward" size={12} color={colors.text} /> : null}
      </View>
    </Pressable>
  );
}
