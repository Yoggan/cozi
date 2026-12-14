import { Icon } from "@/components/icon";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Spinner, Text } from "heroui-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PaymentHeader, usePaymentTheme } from "@/components/payment-controls";
import { SecurityAlertCard, usePendingSecurityAlerts } from "@/components/security-alert-card";
import { ThemeBackdrop } from "@/components/theme-backdrop";

export default function SecurityAlertsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = usePaymentTheme();
  const alerts = usePendingSecurityAlerts();

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.isImmersive ? theme.baseColor : theme.background }}
    >
      <StatusBar style={theme.dark ? "light" : "dark"} />
      {theme.isImmersive && theme.backdrop ? (
        <ThemeBackdrop backdrop={theme.backdrop} height={420} />
      ) : null}

      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}>
        <View style={{ width: "100%", maxWidth: 460, alignSelf: "center" }}>
          <PaymentHeader title="Avisos de seguridad" onBack={() => router.back()} />
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{
          width: "100%",
          maxWidth: 460,
          alignSelf: "center",
          paddingHorizontal: 16,
          paddingTop: 20,
          paddingBottom: Math.max(insets.bottom, 20) + 8,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
          Aquí ves cuando se vincula una cuenta a tu perfil o cuando quitamos una. Si algo no lo
          hiciste tú, avísanos desde el aviso.
        </Text>

        {alerts === undefined ? (
          <View style={{ alignItems: "center", paddingVertical: 24 }}>
            <Spinner />
          </View>
        ) : alerts.length === 0 ? (
          <View
            style={{
              alignItems: "center",
              gap: 8,
              borderRadius: 24,
              borderWidth: 1,
              borderColor: theme.fieldBorder,
              padding: 24,
            }}
          >
            <Icon name="shield-checkmark-outline" size={28} color={theme.icon} />
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>
              Sin avisos por ahora
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 13, textAlign: "center" }}>
              Te avisamos aquí si algo cambia en tus cuentas.
            </Text>
          </View>
        ) : (
          alerts.map((alert) => <SecurityAlertCard alert={alert} key={alert._id} />)
        )}
      </ScrollView>
    </View>
  );
}
