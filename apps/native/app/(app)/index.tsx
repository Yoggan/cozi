import { tabBarClearance } from "@/components/glass-tab-bar";
import { canCheckOwnership } from "@/lib/bank-account-state";
import { paymentLink } from "@/lib/cobro-links";
import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import type { IconName } from "@/components/icon";
import type { BottomSheetBackgroundProps } from "@gorhom/bottom-sheet";
import { useQuery } from "convex/react";
import { createURL } from "expo-linking";
import { useRouter } from "expo-router";
import { Avatar, BottomSheet, Text, useThemeColor } from "heroui-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Clipboard, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { receivingAccountGuidance } from "../../../shared/transfer-guidance";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { AccountsAvatar } from "@/components/accounts-avatar";
import { ActivityRow } from "@/components/activity-row";
import type { ActivityItem } from "@/components/activity-row";
import { BusinessModeHome } from "@/components/business-mode-home";
import { ContactsStrip } from "@/components/contacts-strip";
import { Container } from "@/components/container";
import { FrostedFill } from "@/components/frosted-fill";
import { SecurityAlertsBanner } from "@/components/security-alert-card";
import { ThemeBackdrop } from "@/components/theme-backdrop";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import {
  HOME_BACKDROP_HEIGHT,
  computeBackdropTransform,
  computeHeaderScrimOpacity,
} from "@/lib/home-backdrop";
import { initials } from "@/lib/money";
import type { BackdropOption } from "@/lib/themes";

const PRESS_TIMING = { duration: 100, easing: Easing.out(Easing.quad) };
const ENTER = FadeInDown.duration(360);

type ReceivingPrompt = {
  title: string;
  detail: string;
  actionLabel: string;
  icon: IconName;
};

function usePressScale() {
  const scale = useSharedValue(1);

  const style = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }],
  }));

  return {
    style,
    onPressIn: () => {
      scale.set(withTiming(0.92, PRESS_TIMING));
    },
    onPressOut: () => {
      scale.set(withTiming(1, PRESS_TIMING));
    },
  };
}

function createHandleSheetBackground(baseColor: string, cardColor: string, cardBorder: string) {
  return function HandleSheetBackground({ style, pointerEvents }: BottomSheetBackgroundProps) {
    return (
      <View
        pointerEvents={pointerEvents}
        style={[style, { overflow: "hidden", borderTopWidth: 1, borderColor: cardBorder }]}
      >
        <FrostedFill id="handle-sheet-sheen" baseColor={baseColor} cardColor={cardColor} />
      </View>
    );
  };
}

function HandleActionRow({
  icon,
  label,
  hint,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint: string;
  onPress: () => void;
}) {
  const { accent } = useAppTheme();

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 12,
        borderRadius: 18,
        backgroundColor: "rgba(255, 255, 255, 0.07)",
        borderWidth: 1,
        borderColor: "rgba(255, 255, 255, 0.10)",
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View
        style={{
          width: 38,
          height: 38,
          borderRadius: 19,
          backgroundColor: accent.softHex,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name={icon} size={18} color={accent.hex} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: "#FFFFFF" }} className="text-sm font-semibold">
          {label}
        </Text>
        <Text style={{ color: "rgba(255, 255, 255, 0.62)" }} className="mt-0.5 text-xs">
          {hint}
        </Text>
      </View>
      <Icon name="chevron-forward" size={16} color="rgba(255, 255, 255, 0.35)" />
    </Pressable>
  );
}

function GlassAction({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const press = usePressScale();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      className="items-center gap-2"
      style={{ width: 72 }}
      testID={testID}
    >
      <Animated.View
        style={[
          {
            width: 52,
            height: 52,
            borderRadius: 26,
            backgroundColor: "rgba(255, 255, 255, 0.22)",
            borderWidth: 1,
            borderColor: "rgba(255, 255, 255, 0.20)",
            alignItems: "center",
            justifyContent: "center",
          },
          press.style,
        ]}
      >
        <Icon name={icon} size={22} color="#FFFFFF" />
      </Animated.View>
      <Text style={{ color: "#FFFFFF" }} className="text-center text-xs font-medium">
        {label}
      </Text>
    </Pressable>
  );
}

export default function HomeScreen() {
  const profile = useProfile();

  if (profile.accountType === "business") {
    return <BusinessModeHome />;
  }

  return <PersonalHome />;
}

function ImmersivePersonalHome({
  backdrop,
  activity,
  receivingPrompt,
  receivingAccountDisabled,
  onOpenReceivingAccount,
  onCopyHandle,
  onShareHandle,
}: {
  backdrop: BackdropOption;
  activity: Array<ActivityItem> | undefined;
  receivingPrompt: ReceivingPrompt | null;
  receivingAccountDisabled: boolean;
  onOpenReceivingAccount: () => void;
  onCopyHandle: () => void;
  onShareHandle: () => Promise<void>;
}) {
  const profile = useProfile();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { baseColor, cardColor, cardBorder, accent } = useAppTheme();
  const [isHandleSheetOpen, setIsHandleSheetOpen] = useState(false);
  const handleActionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (handleActionTimerRef.current !== null) {
        clearTimeout(handleActionTimerRef.current);
      }
    };
  }, []);

  const handleSheetBackground = useMemo(
    () => createHandleSheetBackground(baseColor, cardColor, cardBorder),
    [baseColor, cardColor, cardBorder],
  );

  // Scoped to the immersive branch so switching themes remounts the ScrollView and resets scrollY to 0.
  const scrollY = useSharedValue(0);

  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.set(event.contentOffset.y);
  });

  const backdropStyle = useAnimatedStyle(() => {
    const { translateY, scale } = computeBackdropTransform(scrollY.get());

    return { transform: [{ translateY }, { scale }] };
  });

  const headerScrimStyle = useAnimatedStyle(() => ({
    opacity: computeHeaderScrimOpacity(scrollY.get()),
  }));

  async function shareAddMeLink() {
    if (!profile.handle) {
      return;
    }

    const url = createURL("/contacts", { queryParams: { handle: profile.handle } });
    await Share.share({ message: `Agrégame en Cozi: ${url}` });
  }

  function promptHandleActions() {
    if (!profile.handle) {
      return;
    }

    setIsHandleSheetOpen(true);
  }

  function runHandleAction(action: () => void | Promise<void>) {
    setIsHandleSheetOpen(false);

    if (handleActionTimerRef.current !== null) {
      clearTimeout(handleActionTimerRef.current);
    }

    // Let the sheet finish closing before presenting the native share sheet.
    handleActionTimerRef.current = setTimeout(() => {
      handleActionTimerRef.current = null;
      void Promise.resolve(action()).catch(() => {});
    }, 200);
  }

  return (
    <View style={{ flex: 1, backgroundColor: baseColor, overflow: "hidden" }}>
      <Animated.View pointerEvents="none" style={[styles.backdrop, backdropStyle]}>
        <ThemeBackdrop backdrop={backdrop} height={HOME_BACKDROP_HEIGHT} />
      </Animated.View>

      {/* Pinned top bar outside the scroll, so content stops below it instead of sliding under it. */}
      <View
        className="flex-row items-center px-4"
        style={{ paddingTop: insets.top + 10, paddingBottom: 10 }}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: baseColor }, headerScrimStyle]}
        />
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
      </View>

      <View style={{ flex: 1 }}>
        <Animated.ScrollView
          onScroll={onScroll}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingBottom: tabBarClearance(insets.bottom),
          }}
        >
          <View style={{ paddingBottom: 24 }}>
            {/* Centered Hero */}
            <Animated.View entering={ENTER} className="items-center px-6 pt-2.5">
              <Text style={{ color: "rgba(255,255,255,0.85)" }} className="text-sm font-medium">
                Personal · MXN
              </Text>
              <Pressable
                accessibilityLabel="Opciones del handle"
                accessibilityRole="button"
                onPress={promptHandleActions}
              >
                <Text
                  style={{ color: "#FFFFFF" }}
                  className="mt-1 text-4xl font-bold tracking-tight"
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  numberOfLines={2}
                >
                  @{profile.handle ?? "cozi"}
                </Text>
              </Pressable>
              <View className="mt-2 flex-row items-center gap-1.5">
                <Icon name="shield-checkmark-outline" size={14} color="rgba(255,255,255,0.75)" />
                <Text style={{ color: "rgba(255,255,255,0.78)" }} className="text-xs font-medium">
                  CoDi · Sin compartir tu CLABE
                </Text>
              </View>
            </Animated.View>

            {/* Payment actions */}
            <Animated.View entering={ENTER.delay(40)} className="mt-5 flex-row justify-evenly px-4">
              <GlassAction icon="arrow-up" label="Enviar" onPress={() => router.push("/send")} />
              <GlassAction
                icon="scan-outline"
                label="Escanear"
                onPress={() => router.push("/scan")}
              />
              <GlassAction
                icon="arrow-down"
                label="Cobrar"
                onPress={() => router.push("/request")}
              />
            </Animated.View>
          </View>

          <ContactsStrip />

          {/* Translucent Tinted Cards */}
          <View className="mt-5 gap-4 px-4">
            <SecurityAlertsBanner />

            {receivingPrompt ? (
              <Animated.View
                entering={ENTER.delay(80)}
                style={{
                  backgroundColor: cardColor,
                  borderColor: cardBorder,
                  borderWidth: 1,
                  borderRadius: 24,
                  padding: 18,
                }}
              >
                <View className="flex-row items-start gap-3">
                  <View
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 19,
                      backgroundColor: "rgba(255,255,255,0.12)",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name={receivingPrompt.icon} size={20} color="#FFFFFF" />
                  </View>
                  <View className="flex-1">
                    <Text style={{ color: "#FFFFFF" }} className="text-base font-semibold">
                      {receivingPrompt.title}
                    </Text>
                    <Text
                      style={{ color: "rgba(255,255,255,0.72)" }}
                      className="mt-1 text-sm leading-5"
                    >
                      {receivingPrompt.detail}
                    </Text>
                  </View>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: receivingAccountDisabled }}
                  disabled={receivingAccountDisabled}
                  onPress={onOpenReceivingAccount}
                  style={{
                    marginTop: 16,
                    backgroundColor: "#FFFFFF",
                    borderRadius: 999,
                    paddingVertical: 12,
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: "#09090B" }} className="text-sm font-semibold">
                    {receivingPrompt.actionLabel}
                  </Text>
                </Pressable>
              </Animated.View>
            ) : null}

            {/* Recent activity glass card */}
            <Animated.View
              entering={ENTER.delay(120)}
              style={{
                backgroundColor: cardColor,
                borderColor: cardBorder,
                borderWidth: 1,
                borderRadius: 24,
                paddingHorizontal: 16,
                paddingVertical: 14,
              }}
            >
              <View className="mb-2 flex-row items-center justify-between">
                <Text style={{ color: "#FFFFFF" }} className="text-base font-semibold">
                  Actividad reciente
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Ver toda la actividad"
                  hitSlop={12}
                  onPress={() => router.push("/activity")}
                >
                  <Text style={{ color: accent.hex }} className="text-xs font-semibold">
                    Ver todo
                  </Text>
                </Pressable>
              </View>

              {activity === undefined ? (
                <View
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel="Cargando movimientos"
                  accessibilityState={{ busy: true }}
                  className="py-6"
                >
                  <Text style={{ color: "rgba(255,255,255,0.65)" }} className="text-center text-sm">
                    Cargando movimientos…
                  </Text>
                </View>
              ) : activity.length === 0 ? (
                <View className="items-center py-6">
                  <View
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      backgroundColor: "rgba(255,255,255,0.10)",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="swap-horizontal" size={20} color="#FFFFFF" />
                  </View>
                  <Text style={{ color: "#FFFFFF" }} className="mt-3 text-sm font-medium">
                    Aún no hay movimientos
                  </Text>
                  <Text
                    style={{ color: "rgba(255,255,255,0.65)" }}
                    className="mt-1 text-center text-xs"
                  >
                    Manda tu primer pago o cobra con tu @handle.
                  </Text>
                </View>
              ) : (
                activity.map((item, index) => (
                  <View
                    key={item.publicId}
                    style={
                      index > 0
                        ? { borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)" }
                        : undefined
                    }
                  >
                    <ActivityRow
                      item={item}
                      onPress={() =>
                        router.push({
                          pathname: "/order/[publicId]",
                          params: { publicId: item.publicId },
                        })
                      }
                    />
                  </View>
                ))
              )}
            </Animated.View>
          </View>
        </Animated.ScrollView>

        <Animated.View pointerEvents="none" style={[styles.scrollEdgeFade, headerScrimStyle]}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient
                id={`home-edge-fade-${backdrop.id}`}
                x1="0%"
                y1="0%"
                x2="0%"
                y2="100%"
              >
                <Stop offset="0%" stopColor={baseColor} stopOpacity="1" />
                <Stop offset="100%" stopColor={baseColor} stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#home-edge-fade-${backdrop.id})`} />
          </Svg>
        </Animated.View>
      </View>

      <BottomSheet isOpen={isHandleSheetOpen} onOpenChange={setIsHandleSheetOpen}>
        <BottomSheet.Portal>
          <BottomSheet.Overlay />
          <BottomSheet.Content backgroundComponent={handleSheetBackground}>
            <View className="mb-6 items-center gap-2">
              <BottomSheet.Title className="text-center">
                @{profile.handle ?? "cozi"}
              </BottomSheet.Title>
              <BottomSheet.Description className="text-center">
                ¿Qué quieres hacer con tu handle?
              </BottomSheet.Description>
            </View>

            <View className="gap-3">
              <HandleActionRow
                icon="copy-outline"
                label="Copiar"
                hint="Copia tu handle al portapapeles"
                onPress={() => runHandleAction(onCopyHandle)}
              />
              <HandleActionRow
                icon="share-outline"
                label="Compartir"
                hint="Comparte tu handle"
                onPress={() => runHandleAction(onShareHandle)}
              />
              <HandleActionRow
                icon="person-add-outline"
                label="Enviar enlace"
                hint="Para que te agreguen en Cozi"
                onPress={() => runHandleAction(shareAddMeLink)}
              />
            </View>

            <Pressable
              onPress={() => setIsHandleSheetOpen(false)}
              accessibilityRole="button"
              className="mt-4 min-h-12 items-center justify-center py-2"
            >
              <Text className="text-sm font-medium text-muted">Cancelar</Text>
            </Pressable>
          </BottomSheet.Content>
        </BottomSheet.Portal>
      </BottomSheet>
    </View>
  );
}

function PersonalHome() {
  const profile = useProfile();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isImmersive, backdrop } = useAppTheme();
  const activity = useQuery(api.p2p.listActivity, { limit: 4 });
  const bankAccounts = useQuery(api.users.listBankAccounts, {});

  const success = useThemeColor("success");
  const successForeground = useThemeColor("success-foreground");
  const foreground = useThemeColor("foreground");

  const firstName = profile.displayName.split(/\s+/)[0] ?? profile.displayName;

  const checkingAccount = bankAccounts?.find(canCheckOwnership);
  const activatingAccount = bankAccounts?.find((account) => account.status === "pending");

  const receivingPrompt: ReceivingPrompt | null = profile.hasReceivingAccount
    ? null
    : {
        ...receivingAccountGuidance(Boolean(activatingAccount), Boolean(checkingAccount)),
        actionLabel: checkingAccount
          ? "Comprobar"
          : activatingAccount
            ? "Ver progreso"
            : "Agregar CLABE",
        icon: checkingAccount
          ? "shield-checkmark-outline"
          : activatingAccount
            ? "time-outline"
            : "warning-outline",
      };

  const receivingAccountDisabled = bankAccounts === undefined;

  function openReceivingAccount() {
    if (checkingAccount) {
      router.push({ pathname: "/bank-ownership", params: { id: checkingAccount._id } });
    } else if (activatingAccount) {
      router.push({ pathname: "/bank-account-status", params: { id: activatingAccount._id } });
    } else {
      router.push("/profile");
    }
  }

  async function shareHandle() {
    if (!profile.handle) {
      return;
    }

    await Share.share({ message: `Págame en Cozi: ${paymentLink(profile.handle)}` });
  }

  function copyHandle() {
    if (!profile.handle) {
      return;
    }

    Clipboard.setString(`@${profile.handle}`);
  }

  if (isImmersive && backdrop) {
    return (
      <ImmersivePersonalHome
        key={profile._id}
        backdrop={backdrop}
        activity={activity}
        receivingPrompt={receivingPrompt}
        receivingAccountDisabled={receivingAccountDisabled}
        onOpenReceivingAccount={openReceivingAccount}
        onCopyHandle={copyHandle}
        onShareHandle={shareHandle}
      />
    );
  }

  return (
    <Container isScrollable={false} style={{ paddingTop: insets.top, paddingBottom: 0 }}>
      <View className="flex-row items-center gap-3 px-4 pb-3 pt-4">
        <Pressable
          testID="home-account"
          accessibilityLabel="Perfil y cuentas"
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => router.push("/profile")}
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <Avatar size="md" color="success">
            <Avatar.Fallback>{initials(profile.displayName)}</Avatar.Fallback>
          </Avatar>
        </Pressable>
        <View className="flex-1">
          <Text className="text-sm text-muted">Hola</Text>
          <Text numberOfLines={1} className="text-2xl font-semibold tracking-tight text-foreground">
            {firstName}
          </Text>
        </View>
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
        <View className="px-4">
          <View className="rounded-3xl bg-success p-5">
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-medium uppercase tracking-widest text-success-foreground opacity-70">
                Tu @handle
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Compartir mi @handle"
                onPress={shareHandle}
                hitSlop={15}
              >
                <Icon name="share-outline" size={18} color={successForeground} />
              </Pressable>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copiar mi @handle"
              onPress={copyHandle}
            >
              <Text className="mt-1 text-3xl font-bold tracking-tight text-success-foreground">
                @{profile.handle ?? "cozi"}
              </Text>
            </Pressable>
            <Text className="mt-2 text-sm text-success-foreground opacity-80">
              Manda y recibe dinero sin compartir tu CLABE.
            </Text>

            <View className="mt-5 flex-row gap-3">
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push("/send")}
                className="min-h-12 flex-1 items-center justify-center rounded-2xl bg-foreground py-3"
              >
                <Text className="font-semibold text-background">Enviar</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push("/request")}
                className="min-h-12 flex-1 items-center justify-center rounded-2xl bg-black/10 py-3"
              >
                <Text className="font-semibold text-success-foreground">Cobrar</Text>
              </Pressable>
            </View>
          </View>
        </View>

        <ContactsStrip />

        <View className="px-4">
          <View className="mt-4">
            <SecurityAlertsBanner />
          </View>

          {receivingPrompt ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: receivingAccountDisabled }}
              disabled={receivingAccountDisabled}
              onPress={openReceivingAccount}
              className="mt-4 flex-row items-center gap-3 rounded-2xl bg-surface-secondary p-4"
            >
              <Icon name={receivingPrompt.icon} size={22} color={success} />
              <View className="flex-1">
                <Text className="text-sm font-medium text-foreground">{receivingPrompt.title}</Text>
                <Text className="mt-0.5 text-xs text-muted">{receivingPrompt.detail}</Text>
              </View>
              <Icon name="chevron-forward" size={18} color={foreground} />
            </Pressable>
          ) : null}

          <View className="mt-7 flex-row items-center justify-between">
            <Text className="text-lg font-semibold text-foreground">Actividad reciente</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ver toda la actividad"
              hitSlop={12}
              onPress={() => router.push("/activity")}
            >
              <Text className="text-sm font-medium text-success-soft-foreground">Ver todo</Text>
            </Pressable>
          </View>

          <View className="mt-1 rounded-2xl bg-surface px-4">
            {activity === undefined ? (
              <View className="py-8">
                <Text className="text-center text-sm text-muted">Cargando movimientos…</Text>
              </View>
            ) : activity.length === 0 ? (
              <View className="items-center py-10">
                <View className="h-12 w-12 items-center justify-center rounded-full bg-surface-secondary">
                  <Icon name="swap-horizontal" size={22} color={foreground} />
                </View>
                <Text className="mt-3 text-sm font-medium text-foreground">
                  Aún no hay movimientos
                </Text>
                <Text className="mt-1 text-center text-xs text-muted">
                  Manda tu primer pago o cobra con tu @handle.
                </Text>
              </View>
            ) : (
              activity.map((item, index) => (
                <View
                  key={item.publicId}
                  className={index > 0 ? "border-t border-border" : undefined}
                >
                  <ActivityRow
                    item={item}
                    onPress={() =>
                      router.push({
                        pathname: "/order/[publicId]",
                        params: { publicId: item.publicId },
                      })
                    }
                  />
                </View>
              ))
            )}
          </View>
        </View>
      </ScrollView>
    </Container>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: HOME_BACKDROP_HEIGHT,
  },
  scrollEdgeFade: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 16,
  },
});
