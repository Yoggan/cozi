import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRouter } from "expo-router";
import { Spinner, Text, useToast } from "heroui-native";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";

import { FrostedFill } from "@/components/frosted-fill";
import { usePaymentTheme } from "@/components/payment-controls";
import { useAppTheme } from "@/contexts/app-theme-context";
import { getErrorMessage } from "@/lib/errors";

export type SecurityAlert = FunctionReturnType<typeof api.securityAlerts.list>[number];

/** Avisos de seguridad pendientes (los ya atendidos no se repiten). */
export function usePendingSecurityAlerts() {
  const alerts = useQuery(api.securityAlerts.list, {});

  return alerts?.filter((alert) => !alert.handled);
}

export function SecurityAlertCard({ alert }: { alert: SecurityAlert }) {
  const theme = usePaymentTheme();
  const { baseColor, cardColor, cardBorder } = useAppTheme();
  const { toast } = useToast();
  const dismiss = useMutation(api.securityAlerts.dismiss);
  const markLinkedNotMe = useMutation(api.securityAlerts.markAccountLinkedNotMe);
  const markRemovedNotRecognized = useMutation(api.securityAlerts.markAccountRemovedNotRecognized);
  const [busy, setBusy] = useState<"action" | "dismiss" | null>(null);

  async function act() {
    setBusy("action");

    try {
      if (alert.kind === "account_linked") {
        const result = await markLinkedNotMe({ alertId: alert._id });

        toast.show({
          variant: "success",
          label: result.sessionsRevoked
            ? "Quitamos la cuenta y cerramos tus otras sesiones. Abrimos un caso con soporte."
            : "Quitamos la cuenta, pero no pudimos cerrar tus otras sesiones. Cierra sesión en tus otros dispositivos.",
        });
      } else {
        await markRemovedNotRecognized({ alertId: alert._id });
        toast.show({
          variant: "success",
          label: "Abrimos un caso con soporte. Esta cuenta ya no recibirá pagos en tu perfil.",
        });
      }
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos atender el aviso"),
      });
    } finally {
      setBusy(null);
    }
  }

  function confirmAction() {
    if (alert.kind === "account_linked") {
      Alert.alert(
        "¿No vinculaste esta cuenta?",
        "Quitaremos esta cuenta de tu perfil, cerraremos tus otras sesiones y abriremos un caso con soporte. Esta sesión sigue abierta.",
        [
          { text: "Cancelar", style: "cancel" },
          { text: "No fui yo", style: "destructive", onPress: () => void act() },
        ],
      );

      return;
    }

    Alert.alert(
      "¿No reconoces esta cuenta?",
      "Abriremos un caso con soporte. Mientras se revisa, esta cuenta no podrá recibir pagos en tu perfil.",
      [
        { text: "Cancelar", style: "cancel" },
        { text: "No lo reconozco", style: "destructive", onPress: () => void act() },
      ],
    );
  }

  async function hide() {
    setBusy("dismiss");

    try {
      await dismiss({ alertId: alert._id });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos descartar el aviso"),
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={[styles.card, { borderColor: cardBorder }]}>
      <FrostedFill id={`security-alert-${alert._id}`} baseColor={baseColor} cardColor={cardColor} />
      <View style={styles.inner}>
        <View style={styles.header}>
          <View style={[styles.iconWrap, { backgroundColor: theme.warningFill }]}>
            <Icon name="shield-checkmark-outline" size={20} color={theme.warningText} />
          </View>
          <Text style={{ flex: 1, color: theme.text, fontSize: 15, fontWeight: "600" }}>
            {alert.title}
          </Text>
        </View>

        <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>{alert.body}</Text>

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={confirmAction}
            style={({ pressed }) => ({
              borderRadius: 999,
              backgroundColor: theme.ctaFill,
              paddingHorizontal: 16,
              paddingVertical: 9,
              opacity: pressed || busy !== null ? 0.7 : 1,
            })}
          >
            {busy === "action" ? (
              <Spinner color="default" size="sm" />
            ) : (
              <Text style={{ color: theme.ctaText, fontSize: 13, fontWeight: "600" }}>
                {alert.actionLabel}
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            hitSlop={8}
            onPress={() => void hide()}
            style={({ pressed }) => ({
              paddingHorizontal: 8,
              paddingVertical: 9,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, fontWeight: "600" }}>
              {busy === "dismiss" ? "Descartando…" : "Descartar"}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

/** Tarjeta compacta para Inicio y Cuentas; el detalle de cada aviso vive en /security-alerts. */
export function SecurityAlertsBanner({ limit = 1 }: { limit?: number }) {
  const alerts = usePendingSecurityAlerts();
  const theme = usePaymentTheme();
  const router = useRouter();

  if (!alerts?.length) {
    return null;
  }

  return (
    <View style={{ gap: 10 }}>
      {alerts.slice(0, limit).map((alert) => (
        <SecurityAlertCard alert={alert} key={alert._id} />
      ))}
      {alerts.length > limit ? (
        <Pressable accessibilityRole="button" onPress={() => router.push("/security-alerts")}>
          <Text style={[styles.allLink, { color: theme.text }]}>
            Ver todos los avisos ({alerts.length})
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 24,
    borderWidth: 1,
    overflow: "hidden",
  },
  inner: {
    padding: 16,
    gap: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  allLink: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
  },
});
