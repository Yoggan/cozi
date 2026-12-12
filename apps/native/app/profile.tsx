import { receivingAccountLabel } from "../../shared/transfer-guidance";
import { api } from "@cozi/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import { useState } from "react";
import { Button, Chip, cn, Text, useThemeColor, useToast } from "heroui-native";
import { Icon } from "@/components/icon";
import { useRouter } from "expo-router";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown, FadeOutUp, LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AccountsAvatar } from "@/components/accounts-avatar";
import { BankAccountForm } from "@/components/bank-account-form";
import { Container } from "@/components/container";
import { NotificationPreferences } from "@/components/notification-preferences";
import { ProfileCodeCard } from "@/components/profile-code-card";
import { ProfilePhoto } from "@/components/profile-photo";
import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { ThemeToggle } from "@/components/theme-toggle";
import { useAppLock } from "@/contexts/app-lock-context";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useMobileNotifications } from "@/contexts/mobile-notifications-context";
import { useProfile } from "@/contexts/profile-context";

export default function ProfileScreen() {
  const { signOut: handleSignOut } = useMobileNotifications();
  const profile = useProfile();
  const accounts = useQuery(api.users.listBankAccounts);
  const securityPhone = useQuery(api.securityPhone.status, {});
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { preset, backdrop, accent, isImmersive, cardColor, cardBorder } = useAppTheme();
  const { isEnabled: isLockEnabled } = useAppLock();
  const { toast } = useToast();
  const muted = useThemeColor("muted");
  const warning = useThemeColor("warning");

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;
  const iconMuted = isImmersive ? "rgba(255,255,255,0.70)" : muted;

  const [showForm, setShowForm] = useState(false);
  const [showSecuritySheet, setShowSecuritySheet] = useState(false);

  return (
    <Container className="px-5" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center justify-between pb-6 pt-4">
        <View className="flex-row items-center gap-3">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Volver"
            onPress={() => router.back()}
            hitSlop={10}
            className="h-10 w-10 items-center justify-center rounded-full bg-surface"
          >
            <Icon name="arrow-back" size={20} color={muted} />
          </Pressable>
          <Text
            className="text-2xl font-semibold tracking-tight text-foreground"
            style={textPrimary}
          >
            Perfil
          </Text>
        </View>
        <ThemeToggle />
      </View>

      <Animated.View
        entering={FadeInDown.duration(220)}
        className={cn("flex-row items-center gap-4 rounded-3xl p-5", !isImmersive && "bg-surface")}
        style={glass}
      >
        <ProfilePhoto
          borderColor={isImmersive ? "rgba(255, 255, 255, 0.18)" : undefined}
          name={profile.displayName}
          onPress={() => router.push("/edit-profile")}
          size={56}
          uri={profile.avatarUrl}
        />
        <View className="flex-1">
          <Text
            className="text-lg font-semibold text-foreground"
            style={textPrimary}
            testID="profile-name"
          >
            {profile.displayName}
          </Text>
          <Text className="mt-0.5 text-sm text-muted" style={textSecondary} testID="profile-handle">
            @{profile.handle ?? "cozi"}
          </Text>
          {profile.phone ? (
            <Text className="mt-1 text-xs text-muted" style={textSecondary}>
              {profile.phone}
            </Text>
          ) : null}
        </View>
        <Button
          size="sm"
          className="min-h-12"
          accessibilityLabel="Editar perfil"
          testID="profile-edit"
          variant="secondary"
          onPress={() => router.push("/edit-profile")}
        >
          <Button.Label>Editar</Button.Label>
        </Button>
      </Animated.View>

      {profile.accountType === "personal" && profile.handle ? (
        <View className="mt-4">
          <ProfileCodeCard
            handle={profile.handle}
            canReceive={profile.hasReceivingAccount}
            pending={profile.hasPendingBankAccount}
          />
        </View>
      ) : null}

      <NotificationPreferences />

      <Animated.View entering={FadeInDown.duration(220).delay(30)}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cuentas, Cambiar de cuenta"
          onPress={() => router.push("/accounts")}
          className={cn(
            "mt-4 flex-row items-center gap-3 rounded-2xl p-4",
            !isImmersive && "bg-surface",
          )}
          style={glass}
        >
          <AccountsAvatar size="md" />
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
              Cuentas
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              Cambiar de cuenta
            </Text>
          </View>
          <Icon name="swap-horizontal" size={18} color={iconMuted} />
        </Pressable>
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(220).delay(40)}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/theme-preview")}
          className={cn(
            "mt-4 flex-row items-center gap-3 rounded-2xl p-4",
            !isImmersive && "bg-surface",
          )}
          style={glass}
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
            <Icon name="color-palette" size={19} color={accent.hex} />
          </View>
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
              Apariencia y temas
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              {backdrop && backdrop.name !== preset.name
                ? `${preset.name} · ${backdrop.name}`
                : preset.name}
            </Text>
          </View>
          <View
            style={{
              width: 14,
              height: 14,
              borderRadius: 7,
              backgroundColor: accent.hex,
            }}
          />
          <Icon name="chevron-forward" size={18} color={iconMuted} />
        </Pressable>
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(220).delay(60)}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/security")}
          className={cn(
            "mt-3 flex-row items-center gap-3 rounded-2xl p-4",
            !isImmersive && "bg-surface",
          )}
          style={glass}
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
            <Icon name="shield-checkmark" size={19} color={accent.hex} />
          </View>
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
              Seguridad
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              {isLockEnabled ? "PIN activo" : "PIN y biometría"}
            </Text>
          </View>
          <Icon name="chevron-forward" size={18} color={iconMuted} />
        </Pressable>
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(220).delay(65)}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowSecuritySheet(true)}
          className={cn(
            "mt-3 flex-row items-center gap-3 rounded-2xl p-4",
            !isImmersive && "bg-surface",
          )}
          style={glass}
          testID="security-phone-row"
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
            <Icon name="chatbubble-outline" size={19} color={accent.hex} />
          </View>
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
              Teléfono de seguridad
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              {securityPhone === undefined
                ? "Consultando teléfono…"
                : (securityPhone?.maskedPhone ?? "Agrégalo para proteger tus cobros")}
            </Text>
          </View>
          <Icon name="chevron-forward" size={18} color={iconMuted} />
        </Pressable>
      </Animated.View>

      {profile.accountType === "personal" ? (
        <Animated.View entering={FadeInDown.duration(220).delay(70)}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/contacts")}
            className={cn(
              "mt-3 flex-row items-center gap-3 rounded-2xl p-4",
              !isImmersive && "bg-surface",
            )}
            style={glass}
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
              <Icon name="people" size={19} color={accent.hex} />
            </View>
            <View className="flex-1">
              <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
                Contactos
              </Text>
              <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                Envía o cobra en un toque
              </Text>
            </View>
            <Icon name="chevron-forward" size={18} color={iconMuted} />
          </Pressable>
        </Animated.View>
      ) : null}

      {profile.business ? (
        <Animated.View entering={FadeInDown.duration(220).delay(75)}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/business")}
            className={cn(
              "mt-3 flex-row items-center gap-3 rounded-2xl p-4",
              !isImmersive && "bg-surface",
            )}
            style={glass}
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
              <Icon name="business" size={19} color={accent.hex} />
            </View>
            <View className="flex-1">
              <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
                Mi negocio
              </Text>
              <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                {profile.business.name}
                {profile.business.handle ? ` · @${profile.business.handle}` : ""}
              </Text>
            </View>
            <Icon name="chevron-forward" size={18} color={iconMuted} />
          </Pressable>
        </Animated.View>
      ) : null}

      {profile.accountType === "personal" ? (
        <Animated.View
          layout={LinearTransition.duration(200)}
          entering={FadeInDown.duration(220).delay(80)}
          className="mt-6 flex-row items-center justify-between"
        >
          <View className="flex-1 pe-2">
            <Text className="text-lg font-semibold text-foreground" style={textPrimary}>
              Cuentas para recibir
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              Tu CLABE solo se comparte con Pey.
            </Text>
          </View>
          <Button
            className="min-h-12"
            accessibilityLabel={
              showForm ? "Cerrar formulario de cuenta bancaria" : "Agregar cuenta bancaria"
            }
            accessibilityState={{ expanded: showForm }}
            size="sm"
            variant="secondary"
            onPress={() => setShowForm((value) => !value)}
          >
            <Button.Label>{showForm ? "Cerrar" : "Agregar"}</Button.Label>
          </Button>
        </Animated.View>
      ) : null}

      {showForm && profile.accountType === "personal" ? (
        <Animated.View
          entering={FadeInDown.duration(220)}
          exiting={FadeOutUp.duration(160)}
          layout={LinearTransition.duration(200)}
          className={cn("mt-3 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
          style={glass}
        >
          <BankAccountForm
            onLinked={(result) => {
              setShowForm(false);

              if (result.status === "pending") {
                router.push({
                  pathname: "/bank-account-status",
                  params: { id: result.bankAccountId },
                });
              } else {
                toast.show({ variant: "success", label: "Cuenta vinculada" });
              }
            }}
          />
        </Animated.View>
      ) : null}

      {profile.accountType === "personal" ? (
        <Animated.View
          layout={LinearTransition.duration(200)}
          entering={FadeInDown.duration(220).delay(120)}
          className={cn("mt-3 rounded-2xl px-4", !isImmersive && "bg-surface")}
          style={glass}
        >
          {accounts === undefined ? (
            <View
              className="py-6"
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Cargando cuentas"
              accessibilityState={{ busy: true }}
            >
              <Text className="text-center text-sm text-muted" style={textSecondary}>
                Cargando cuentas…
              </Text>
            </View>
          ) : accounts.length === 0 ? (
            <View className="items-center py-8">
              <Icon name="business-outline" size={24} color={iconMuted} />
              <Text className="mt-2 text-sm font-medium text-foreground" style={textPrimary}>
                Sin cuentas todavía
              </Text>
              <Text className="mt-1 text-center text-xs text-muted" style={textSecondary}>
                Agrega una CLABE o tarjeta de débito para recibir pagos.
              </Text>
            </View>
          ) : (
            accounts.map((account, index) => (
              <View key={account._id} className={index > 0 ? "border-t border-border" : undefined}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({
                      pathname: "/bank-account-status",
                      params: { id: account._id },
                    })
                  }
                  className="flex-row items-center gap-3 py-3"
                >
                  <View className="h-9 w-9 items-center justify-center rounded-full bg-surface-secondary">
                    <Icon name="card-outline" size={18} color={iconMuted} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-sm font-medium text-foreground" style={textPrimary}>
                      {account.institution ??
                        (account.accountType === "clabe" ? "CLABE" : "Tarjeta")}{" "}
                      · {account.accountNumberMasked}
                    </Text>
                    <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                      {account.holderName}
                    </Text>
                    {account.isActive ? (
                      <Text className="mt-0.5 text-xs font-semibold text-success">
                        Aquí recibes tus pagos
                      </Text>
                    ) : null}
                  </View>
                  <Chip
                    size="sm"
                    variant="soft"
                    color={
                      account.isActive
                        ? "success"
                        : account.status === "rejected"
                          ? "danger"
                          : account.status === "pending"
                            ? "warning"
                            : "default"
                    }
                  >
                    <Chip.Label>{receivingAccountLabel(account)}</Chip.Label>
                  </Chip>
                  <Icon name="chevron-forward" size={16} color={iconMuted} />
                </Pressable>

                {account.status === "pending" ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({
                        pathname: "/bank-account-status",
                        params: { id: account._id },
                      })
                    }
                    className="mb-3 flex-row items-center gap-2 rounded-xl bg-warning-soft px-3 py-2"
                  >
                    <Icon name="time-outline" size={14} color={warning} />
                    <Text className="flex-1 text-xs font-medium text-warning-soft-foreground">
                      Activación CoDi con Banxico (1–5 días hábiles) · Toca para ver el progreso
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ))
          )}
        </Animated.View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={handleSignOut}
        className={cn(
          "mt-6 min-h-12 flex-row items-center justify-center gap-2 rounded-2xl py-3",
          !isImmersive && "bg-surface",
        )}
        style={glass}
      >
        <Icon name="log-out-outline" size={18} color={iconMuted} />
        <Text className="text-sm font-medium text-foreground" style={textPrimary}>
          Cerrar sesión
        </Text>
      </Pressable>

      <Text className="mt-6 text-center text-xs text-muted" style={textSecondary}>
        cozi · MXN · Hecho en México
      </Text>

      <View className="h-8" />

      <SecurityCodeSheet
        visible={showSecuritySheet}
        mode="change"
        onClose={() => setShowSecuritySheet(false)}
        onVerified={() => undefined}
      />
    </Container>
  );
}
