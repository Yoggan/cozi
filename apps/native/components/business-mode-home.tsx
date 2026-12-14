import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { Spinner, Text } from "heroui-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AccountsAvatar } from "@/components/accounts-avatar";
import { Container } from "@/components/container";
import { FirstPaymentChecklist } from "@/components/first-payment-checklist";
import { tabBarClearance } from "@/components/glass-tab-bar";
import { SecurityAlertsBanner } from "@/components/security-alert-card";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { BUSINESS_SUMMARY_LIMIT, businessSummary } from "../../shared/business-orders";
import { formatMxn } from "@/lib/money";

export function BusinessModeHome() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const profile = useProfile();
  const businessId = profile.business?._id;

  const orders = useQuery(
    api.orders.listBusinessOrders,
    businessId ? { businessId, limit: BUSINESS_SUMMARY_LIMIT } : "skip",
  );

  const { accent, isImmersive, cardColor, cardBorder } = useAppTheme();

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;

  const summary = orders && businessSummary(orders);

  return (
    <Container
      className="px-4"
      isScrollable={false}
      style={{ paddingTop: insets.top, paddingBottom: 0 }}
    >
      <View className="flex-row items-center justify-between gap-3 pb-3 pt-4">
        <View className="flex-1 flex-row items-center gap-3">
          <Pressable
            accessibilityLabel="Perfil y cuentas"
            accessibilityRole="button"
            hitSlop={10}
            testID="home-account"
            onPress={() => router.push("/profile")}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
          >
            <AccountsAvatar size="sm" />
          </Pressable>
          <View className="flex-1">
            <Text
              className="text-xs font-medium uppercase tracking-widest text-muted"
              style={textSecondary}
            >
              Modo negocio
            </Text>
            <Text
              numberOfLines={1}
              className="text-2xl font-semibold tracking-tight text-foreground"
              style={textPrimary}
            >
              {profile.business?.name ?? profile.displayName}
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityLabel="Configuración del negocio"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => router.push("/business")}
          className="h-10 w-10 items-center justify-center rounded-full"
          style={({ pressed }) => [glass, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Icon name="settings-outline" size={19} color={isImmersive ? "#FFFFFF" : accent.hex} />
        </Pressable>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: 12,
          paddingBottom: tabBarClearance(insets.bottom),
        }}
      >
        <View className="gap-4">
          <SecurityAlertsBanner />

          <View className="rounded-3xl p-5" style={glass}>
            <View className="flex-row items-center gap-3">
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: accent.softHex,
                }}
              >
                <Icon name="storefront" size={22} color={accent.hex} />
              </View>
              <View className="flex-1">
                <Text className="text-lg font-semibold text-foreground" style={textPrimary}>
                  {profile.business?.name ?? "Tu negocio"}
                </Text>
                <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                  {profile.business?.handle ? `@${profile.business.handle}` : "Sin @handle"}
                </Text>
              </View>
            </View>

            {summary === undefined ? (
              <View
                accessible
                accessibilityRole="progressbar"
                accessibilityState={{ busy: true }}
                accessibilityLabel="Cargando totales"
                className="mt-4 items-center py-3"
              >
                <Spinner size="sm" />
              </View>
            ) : (
              <>
                <View className="mt-4 flex-row gap-3">
                  <View
                    className="flex-1 rounded-2xl p-3"
                    style={{
                      backgroundColor: isImmersive
                        ? "rgba(255, 255, 255, 0.06)"
                        : "rgba(0, 0, 0, 0.04)",
                    }}
                  >
                    <Text className="text-xs font-medium text-muted" style={textSecondary}>
                      Cobrado
                    </Text>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      className="mt-1 text-lg font-bold tabular-nums text-foreground"
                      style={textPrimary}
                    >
                      {formatMxn(summary.collectedCents)}
                    </Text>
                  </View>
                  <View
                    className="flex-1 rounded-2xl p-3"
                    style={{
                      backgroundColor: isImmersive
                        ? "rgba(255, 255, 255, 0.06)"
                        : "rgba(0, 0, 0, 0.04)",
                    }}
                  >
                    <Text className="text-xs font-medium text-muted" style={textSecondary}>
                      Por cobrar
                    </Text>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      className="mt-1 text-lg font-bold tabular-nums text-foreground"
                      style={textPrimary}
                    >
                      {formatMxn(summary.pendingCents)}
                    </Text>
                    <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                      {summary.pendingLabel}
                    </Text>
                  </View>
                </View>
                <Text className="mt-3 text-[13px] text-muted" style={textSecondary}>
                  {summary.caption}
                </Text>
              </>
            )}
          </View>

          {profile.business ? <FirstPaymentChecklist business={profile.business} /> : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/business-order")}
            className="flex-row items-center gap-3 rounded-2xl p-4"
            style={glass}
          >
            <Icon name="add-circle-outline" size={20} color={accent.hex} />
            <Text className="flex-1 text-sm font-semibold text-foreground" style={textPrimary}>
              Nuevo pedido
            </Text>
            <Icon name="chevron-forward" size={18} color={accent.hex} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/scan")}
            className="flex-row items-center gap-3 rounded-2xl p-4"
            style={glass}
          >
            <Icon name="scan-outline" size={20} color={accent.hex} />
            <Text className="flex-1 text-sm font-semibold text-foreground" style={textPrimary}>
              Escanear
            </Text>
            <Icon name="chevron-forward" size={18} color={accent.hex} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/business-closeout")}
            className="flex-row items-center gap-3 rounded-2xl p-4"
            style={glass}
          >
            <Icon name="receipt-outline" size={20} color={accent.hex} />
            <Text className="flex-1 text-sm font-semibold text-foreground" style={textPrimary}>
              Corte diario
            </Text>
            <Icon name="chevron-forward" size={18} color={accent.hex} />
          </Pressable>

          <Text className="mt-4 text-center text-xs text-muted" style={textSecondary}>
            Cambia a tu cuenta personal desde Perfil → Cuentas.
          </Text>
        </View>
      </ScrollView>
    </Container>
  );
}
