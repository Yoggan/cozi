import { api } from "@cozi/backend/convex/_generated/api";
import { handleGuidance } from "../../shared/identity";
import { HANDLE_PATTERN } from "@cozi/backend/convex/lib/identifiers";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Container } from "@/components/container";
import { GlassField, PrimaryPillButton } from "@/components/payment-controls";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useMobileNotifications } from "@/contexts/mobile-notifications-context";

export function ChooseHandle() {
  const insets = useSafeAreaInsets();
  const { isImmersive } = useAppTheme();
  const { signOut } = useMobileNotifications();
  const ensureProfile = useMutation(api.users.ensureProfile);
  const [openedAt] = useState(Date.now);
  const reservedHandle = useQuery(api.waitlist.getReservedHandle, { now: openedAt });
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const input = draft ?? reservedHandle ?? "";
  const handle = input.trim().replace(/^@/, "").toLowerCase();
  const valid = HANDLE_PATTERN.test(handle);
  const canSave = reservedHandle !== undefined && valid && !saving;
  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;

  async function save() {
    if (!canSave) {
      return;
    }

    setSaving(true);
    setError(undefined);

    try {
      await ensureProfile({ handle });
    } catch (error_) {
      setError(
        error_ instanceof ConvexError ? String(error_.data) : "No pudimos guardar tu @handle.",
      );
      setSaving(false);
    }
  }

  return (
    <Container isScrollable={false} className="px-5">
      <KeyboardAwareScrollView
        bottomOffset={24}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingTop: insets.top + 24,
          paddingBottom: 24,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="mx-auto w-full max-w-[460px] gap-5">
          <Text
            accessibilityRole="header"
            className="text-3xl font-semibold text-foreground"
            style={textPrimary}
          >
            Elige tu @handle
          </Text>
          <Text className="text-sm leading-6 text-muted" style={textSecondary}>
            Así te encuentran y te pagan en Cozi. Una vez que lo guardes, será permanente.
          </Text>
          <GlassField
            autoCapitalize="none"
            autoCorrect={false}
            hint={
              reservedHandle === undefined
                ? "Buscando tu @handle reservado…"
                : handleGuidance(handle, valid)
            }
            icon="at"
            label="Tu @handle"
            onChangeText={(value) => {
              setDraft(value);
              setError(undefined);
            }}
            placeholder="tu_handle"
            testID="onboarding-handle"
            value={input}
          />
          {error ? (
            <Text accessibilityRole="alert" className="text-foreground" style={textPrimary}>
              {error}
            </Text>
          ) : null}
          <PrimaryPillButton
            isDisabled={!canSave}
            isSubmitting={saving}
            label="Guardar mi @handle"
            onPress={save}
            testID="onboarding-handle-save"
          />
          <Text
            accessibilityRole="button"
            className="self-center p-3 text-sm font-semibold text-muted"
            onPress={() => {
              void signOut().catch(() => setError("No pudimos cerrar sesión."));
            }}
            style={textSecondary}
          >
            Cerrar sesión
          </Text>
        </View>
      </KeyboardAwareScrollView>
    </Container>
  );
}
