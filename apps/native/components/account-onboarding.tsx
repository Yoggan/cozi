import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import type { IconName } from "@/components/icon";
import { useMutation } from "convex/react";
import { selectionAsync } from "expo-haptics";
import { useRouter } from "expo-router";
import { useThemeColor, useToast } from "heroui-native";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BankAccountForm } from "@/components/bank-account-form";
import { PrimaryPillButton } from "@/components/payment-controls";
import { ThemeBackdrop } from "@/components/theme-backdrop";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";

const STEPS: Array<{
  icon: IconName;
  title: string;
  body: string;
}> = [
  {
    icon: "at",
    title: "Este es tu @handle",
    body: "Es tu identidad en Cozi. Compártelo para que te paguen o te agreguen; no necesitas dar tu CLABE.",
  },
  {
    icon: "swap-horizontal",
    title: "Enviar y cobrar",
    body: "Manda dinero a un @handle o crea un cobro y compártelo por WhatsApp. Tú decides el monto y la nota.",
  },
  {
    icon: "chatbubbles-outline",
    title: "Todo en un lugar",
    body: "Guarda contactos, revisa tus movimientos y habla con quien te paga desde Actividad y Mensajes.",
  },
  // Último paso obligatorio: completeOnboarding exige una CLABE vinculada.
  {
    icon: "card-outline",
    title: "Vincula tu CLABE",
    body: "Agrega tu CLABE una sola vez. Después comprobamos que es tuya con un pago de $0.01. El dinero llega directo a tu cuenta con CoDi.",
  },
];

export function AccountOnboarding() {
  const insets = useSafeAreaInsets();
  const { backdrop, accent, isLight: lightMode } = useAppTheme();
  const background = useThemeColor("background");
  const surface = useThemeColor("surface");
  const border = useThemeColor("border");
  const baseColor = backdrop?.baseColor ?? background;
  const cardColor = backdrop?.cardColor ?? surface;
  const cardBorder = backdrop?.cardBorder ?? border;
  const isLight = lightMode && !backdrop;
  const titleColor = isLight ? "#09090B" : "#FFFFFF";
  const bodyColor = isLight ? "rgba(9, 9, 11, 0.65)" : "rgba(255, 255, 255, 0.72)";
  const mutedColor = isLight ? "rgba(9, 9, 11, 0.55)" : "rgba(255, 255, 255, 0.62)";
  const iconBorder = isLight ? "rgba(0, 0, 0, 0.08)" : "rgba(255, 255, 255, 0.12)";
  const dotColor = isLight ? "rgba(0, 0, 0, 0.22)" : "rgba(255, 255, 255, 0.25)";
  const completeOnboarding = useMutation(api.users.completeOnboarding);
  const profile = useProfile();
  const router = useRouter();
  const { toast } = useToast();
  const [step, setStep] = useState(0);
  const [isSaving, setIsSaving] = useState(false);

  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  const needsAccount = isLast && !profile.hasReceivingAccount && !profile.hasPendingBankAccount;

  async function finish() {
    if (isSaving) {
      return;
    }

    setIsSaving(true);

    try {
      await completeOnboarding({});
    } catch (error) {
      toast.show({
        variant: "danger",
        label: error instanceof Error ? error.message : "No pudimos guardar el onboarding",
      });
      setIsSaving(false);
    }
  }

  function next() {
    void selectionAsync();

    if (isLast) {
      void finish();

      return;
    }

    setStep((value) => value + 1);
  }

  function previous() {
    void selectionAsync();
    setStep((value) => Math.max(0, value - 1));
  }

  return (
    <View style={{ flex: 1, backgroundColor: baseColor }}>
      {backdrop ? <ThemeBackdrop backdrop={backdrop} height={520} /> : null}

      <View
        style={{
          flex: 1,
          paddingTop: insets.top + 8,
          paddingBottom: Math.max(insets.bottom, 20) + 8,
          paddingHorizontal: 20,
        }}
      >
        <View style={styles.topRow}>
          <Text style={[styles.stepLabel, { color: mutedColor }]}>
            Paso {step + 1} de {STEPS.length}
          </Text>
          {isLast ? null : (
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => setStep(STEPS.length - 1)}
              testID="onboarding-skip"
            >
              <Text style={[styles.skip, { color: titleColor }]}>Saltar</Text>
            </Pressable>
          )}
        </View>

        <KeyboardAwareScrollView
          bottomOffset={24}
          style={styles.center}
          contentContainerStyle={styles.centerContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Animated.View key={step} entering={FadeInDown.duration(280)} style={styles.content}>
            <View
              style={[
                styles.iconWrap,
                { backgroundColor: accent.softHex, borderColor: iconBorder },
              ]}
            >
              <Icon name={current.icon} size={38} color={accent.hex} />
            </View>

            <Text style={[styles.title, { color: titleColor }]}>{current.title}</Text>
            <Text style={[styles.body, { color: bodyColor }]}>{current.body}</Text>

            <View style={[styles.tip, { backgroundColor: cardColor, borderColor: cardBorder }]}>
              <Icon name="shield-checkmark-outline" size={18} color={accent.hex} />
              <Text style={[styles.tipText, { color: bodyColor }]}>
                Tu CLABE solo se comparte con Pey. En Cozi compartes tu @handle.
              </Text>
            </View>

            {needsAccount ? (
              <View style={[styles.form, { backgroundColor: cardColor, borderColor: cardBorder }]}>
                <BankAccountForm
                  onLinked={async (result) => {
                    await completeOnboarding({});
                    router.push({
                      pathname: "/bank-ownership",
                      params: { id: result.bankAccountId },
                    });
                  }}
                />
              </View>
            ) : null}
          </Animated.View>
        </KeyboardAwareScrollView>

        <View style={styles.footer}>
          <View style={styles.dots}>
            {STEPS.map((item, index) => (
              <View
                key={item.title}
                style={[
                  styles.dot,
                  {
                    width: index === step ? 20 : 7,
                    backgroundColor: index === step ? accent.hex : dotColor,
                  },
                ]}
              />
            ))}
          </View>

          {needsAccount ? null : (
            <PrimaryPillButton
              isDisabled={isSaving}
              isSubmitting={isSaving}
              label={isLast ? "Empezar" : "Siguiente"}
              onPress={next}
            />
          )}

          {step > 0 ? (
            <Pressable accessibilityRole="button" onPress={previous} style={styles.backButton}>
              <Text style={[styles.backLabel, { color: mutedColor }]}>Anterior</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topRow: {
    width: "100%",
    maxWidth: 460,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  stepLabel: {
    color: "rgba(255, 255, 255, 0.62)",
    fontSize: 12,
    fontWeight: "600",
  },
  skip: {
    color: "rgba(255, 255, 255, 0.82)",
    fontSize: 13,
    fontWeight: "600",
  },
  center: {
    flex: 1,
    width: "100%",
    maxWidth: 460,
    alignSelf: "center",
  },
  centerContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingVertical: 16,
  },
  form: {
    width: "100%",
    gap: 12,
    padding: 16,
    borderRadius: 24,
    borderWidth: 1,
  },
  content: {
    alignItems: "center",
    gap: 18,
  },
  iconWrap: {
    width: 88,
    height: 88,
    borderRadius: 44,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    color: "#FFFFFF",
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.4,
    textAlign: "center",
  },
  body: {
    maxWidth: 340,
    color: "rgba(255, 255, 255, 0.72)",
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
  },
  tip: {
    width: "100%",
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
  },
  tipText: {
    flex: 1,
    color: "rgba(255, 255, 255, 0.72)",
    fontSize: 12,
    lineHeight: 18,
  },
  footer: {
    width: "100%",
    maxWidth: 460,
    alignSelf: "center",
    gap: 14,
  },
  dots: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 7,
  },
  dot: {
    height: 7,
    borderRadius: 4,
  },
  backButton: {
    alignSelf: "center",
    paddingVertical: 4,
    paddingHorizontal: 12,
  },
  backLabel: {
    color: "rgba(255, 255, 255, 0.62)",
    fontSize: 13,
    fontWeight: "600",
  },
});
