import { Icon } from "@/components/icon";
import type { IconName } from "@/components/icon";
import { ImpactFeedbackStyle, impactAsync, selectionAsync } from "expo-haptics";
import { useThemeColor } from "heroui-native";
import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { TextInputProps } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { amountGuidance } from "../../shared/transfer-guidance";
import { formatMxn } from "@/lib/money";
import { useAppTheme } from "@/contexts/app-theme-context";
import { COZI_DARK_COLORS, COZI_LIGHT_COLORS } from "@/lib/themes";

const PRESS_TIMING = { duration: 100, easing: Easing.out(Easing.quad) };
const QUICK_AMOUNTS = [100, 200, 500, 1000];

/** Liquid-glass palette that stays readable on backdrops and in Clásico light/dark. */
export function usePaymentTheme() {
  const { isImmersive, isDark, backdrop, baseColor } = useAppTheme();
  const foreground = useThemeColor("foreground");
  const muted = useThemeColor("muted");
  const background = useThemeColor("background");
  const dark = isImmersive || isDark;
  const tintFill = isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(9, 9, 11, 0.04)";
  const tintFocusFill = isDark ? "rgba(255, 255, 255, 0.11)" : "rgba(9, 9, 11, 0.05)";

  // A white tint lets a busy photo show through, so fields on backdrops get a dark scrim.
  const fieldFill = isImmersive ? "rgba(0, 0, 0, 0.42)" : tintFill;
  const fieldFocusFill = isImmersive ? "rgba(0, 0, 0, 0.52)" : tintFocusFill;

  return {
    isImmersive,
    backdrop,
    baseColor,
    background,
    dark,
    text: dark ? "#FFFFFF" : foreground,
    textMuted: dark ? "rgba(255, 255, 255, 0.72)" : muted,
    caption: dark ? "rgba(255, 255, 255, 0.66)" : muted,
    icon: dark ? "rgba(255, 255, 255, 0.75)" : muted,
    placeholder: dark ? "rgba(255, 255, 255, 0.62)" : "rgba(9, 9, 11, 0.65)",
    fieldFill,
    fieldBorder: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(9, 9, 11, 0.12)",
    fieldFocusFill,
    fieldFocusBorder: dark ? "rgba(255, 255, 255, 0.55)" : "rgba(9, 9, 11, 0.40)",
    noteFill: fieldFill,
    noteBorder: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(9, 9, 11, 0.12)",
    pillFill: dark ? "rgba(255, 255, 255, 0.11)" : "rgba(9, 9, 11, 0.05)",
    pillBorder: dark ? "rgba(255, 255, 255, 0.18)" : "rgba(9, 9, 11, 0.08)",
    headerFill: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(9, 9, 11, 0.05)",
    headerBorder: dark ? "rgba(255, 255, 255, 0.18)" : "rgba(9, 9, 11, 0.08)",
    ctaFill: (dark ? COZI_DARK_COLORS : COZI_LIGHT_COLORS).primaryAction,
    ctaText: (dark ? COZI_DARK_COLORS : COZI_LIGHT_COLORS).primaryActionText,
    successFill: dark ? "rgba(34, 197, 94, 0.16)" : "rgba(34, 197, 94, 0.10)",
    successBorder: dark ? "rgba(74, 222, 128, 0.40)" : "rgba(22, 163, 74, 0.28)",
    successText: dark ? "#86EFAC" : "#15803D",
    warningFill: "rgba(251, 191, 36, 0.14)",
    warningBorder: dark ? "rgba(251, 191, 36, 0.34)" : "rgba(217, 119, 6, 0.30)",
    warningText: dark ? "#FCD34D" : "#B45309",
    dangerFill: dark ? "rgba(239, 68, 68, 0.16)" : "rgba(239, 68, 68, 0.08)",
    dangerBorder: dark ? "rgba(248, 113, 113, 0.36)" : "rgba(220, 38, 38, 0.26)",
    dangerText: dark ? "#FCA5A5" : "#B91C1C",
  };
}

export function PaymentHeader({
  title,
  onBack,
  modal = false,
}: {
  title: string;
  onBack: () => void;
  modal?: boolean;
}) {
  const theme = usePaymentTheme();

  return (
    <View style={styles.header}>
      <Pressable
        accessibilityLabel={modal ? "Cerrar" : "Volver"}
        accessibilityRole="button"
        hitSlop={8}
        onPress={onBack}
        style={({ pressed }) => [
          styles.headerButton,
          {
            backgroundColor: theme.headerFill,
            borderColor: theme.headerBorder,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <Icon name={modal ? "close" : "arrow-back"} size={20} color={theme.text} />
      </Pressable>
      <Text
        numberOfLines={1}
        style={[styles.headerTitle, { color: theme.text }]}
        accessibilityRole="header"
      >
        {title}
      </Text>
      <View style={styles.headerSpacer} />
    </View>
  );
}

type GlassFieldProps = {
  icon: IconName;
  label: string;
  hint?: string;
  multiline?: boolean;
  onFocusChange?: (focused: boolean) => void;
  testID?: string;
} & Pick<
  TextInputProps,
  | "value"
  | "onChangeText"
  | "placeholder"
  | "keyboardType"
  | "autoCapitalize"
  | "autoCorrect"
  | "autoFocus"
  | "returnKeyType"
  | "secureTextEntry"
>;

export function GlassField({
  icon,
  label,
  hint,
  multiline = false,
  onFocusChange,
  ...props
}: GlassFieldProps) {
  const theme = usePaymentTheme();
  const [focused, setFocused] = useState(false);
  const fill = multiline ? theme.noteFill : theme.fieldFill;
  const border = multiline ? theme.noteBorder : theme.fieldBorder;
  const onPhoto = theme.isImmersive ? styles.photoTextShadow : undefined;

  return (
    <View style={styles.group}>
      <Text style={[styles.label, { color: theme.textMuted }, onPhoto]}>{label}</Text>
      <View
        style={[
          styles.field,
          multiline ? styles.noteField : styles.inputField,
          {
            backgroundColor: focused ? theme.fieldFocusFill : fill,
            borderColor: focused ? theme.fieldFocusBorder : border,
          },
        ]}
      >
        <Icon
          name={icon}
          size={17}
          color={focused ? theme.text : theme.icon}
          style={multiline ? styles.noteIcon : undefined}
        />
        <TextInput
          {...props}
          accessibilityLabel={label}
          accessibilityHint={hint}
          multiline={multiline}
          onBlur={() => {
            setFocused(false);
            onFocusChange?.(false);
          }}
          onFocus={() => {
            setFocused(true);
            onFocusChange?.(true);
          }}
          placeholderTextColor={theme.placeholder}
          selectionColor={theme.text}
          cursorColor={theme.text}
          underlineColorAndroid="transparent"
          style={[styles.input, multiline && styles.noteInput, { color: theme.text }]}
        />
      </View>
      {hint ? <Text style={[styles.hint, { color: theme.textMuted }, onPhoto]}>{hint}</Text> : null}
    </View>
  );
}

export function HeroAmount({
  value,
  onChangeText,
  amountCents,
  kind,
  minimumCents,
  problem,
}: {
  value: string;
  onChangeText: (value: string) => void;
  amountCents: number | null;
  kind: "send" | "request";
  minimumCents?: number;
  /** A limit the guidance doesn't cover, such as the maximum. */
  problem?: string | null;
}) {
  const theme = usePaymentTheme();

  const guidance =
    minimumCents === undefined
      ? null
      : amountGuidance({ kind, input: value, cents: amountCents, minimumCents }, formatMxn);

  const isInvalid = Boolean(guidance?.invalid || problem);
  const hint = guidance?.invalid ? guidance.text : (problem ?? guidance?.text);
  const [valueWidth, setValueWidth] = useState(0);
  const correction = isInvalid ? hint : null;

  useEffect(() => {
    if (correction) {
      AccessibilityInfo.announceForAccessibilityWithOptions(correction, { queue: true });
    }
  }, [correction]);

  return (
    <View style={styles.hero}>
      <View style={styles.amountRow}>
        <Text style={[styles.amountPrefix, { color: theme.text }]}>$</Text>
        <TextInput
          accessibilityLabel="Monto en pesos"
          accessibilityHint={guidance?.text}
          testID="transfer-amount"
          value={value}
          onChangeText={(next) => onChangeText(next.replaceAll(/[^\d.,\u2212-]/g, ""))}
          placeholder="0.00"
          placeholderTextColor={theme.placeholder}
          keyboardType="decimal-pad"
          selectionColor={theme.text}
          cursorColor={theme.text}
          underlineColorAndroid="transparent"
          style={[styles.amountInput, { width: Math.max(valueWidth + 8, 48), color: theme.text }]}
        />
      </View>
      <Text
        accessible={false}
        importantForAccessibility="no"
        numberOfLines={1}
        onLayout={(event) => setValueWidth(event.nativeEvent.layout.width)}
        pointerEvents="none"
        style={styles.amountMeasure}
      >
        {value || "0.00"}
      </Text>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.mxnPill, { backgroundColor: theme.pillFill, borderColor: theme.pillBorder }]}
      >
        <Text style={[styles.mxnLabel, { color: theme.textMuted }]}>MXN</Text>
      </View>
      {hint && (
        <Text
          style={[
            styles.amountHint,
            { color: isInvalid ? theme.dangerText : theme.caption },
            theme.isImmersive ? styles.photoTextShadow : undefined,
          ]}
        >
          {hint}
        </Text>
      )}
    </View>
  );
}

export function SelectablePill({
  label,
  accessibilityLabel = label,
  selected,
  onSelect,
}: {
  label: string;
  accessibilityLabel?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const theme = usePaymentTheme();

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => {
        void selectionAsync();
        onSelect();
      }}
      style={({ pressed }) => [
        styles.selectablePill,
        {
          backgroundColor: selected ? theme.ctaFill : theme.pillFill,
          borderColor: selected ? theme.ctaFill : theme.pillBorder,
          opacity: pressed ? 0.82 : 1,
        },
      ]}
    >
      <Text style={[styles.selectableLabel, { color: selected ? theme.ctaText : theme.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function QuickAmountPicker({
  amountCents,
  onSelect,
}: {
  amountCents: number | null;
  onSelect: (amount: number) => void;
}) {
  return (
    <View style={styles.quickRow}>
      {QUICK_AMOUNTS.map((amount) => (
        <SelectablePill
          key={amount}
          accessibilityLabel={`${amount} pesos`}
          label={`$${amount.toLocaleString("es-MX")}`}
          selected={amountCents === amount * 100}
          onSelect={() => onSelect(amount)}
        />
      ))}
    </View>
  );
}

export function PrimaryPillButton({
  label,
  isDisabled,
  isSubmitting,
  onPress,
  testID,
}: {
  label: string;
  isDisabled: boolean;
  isSubmitting: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = usePaymentTheme();
  const scale = useSharedValue(1);

  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const inactive = isDisabled || isSubmitting;

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy: isSubmitting, disabled: inactive }}
      disabled={inactive}
      onPress={() => {
        void impactAsync(ImpactFeedbackStyle.Light);
        onPress();
      }}
      onPressIn={() => {
        scale.value = withTiming(0.97, PRESS_TIMING);
      }}
      onPressOut={() => {
        scale.value = withTiming(1, PRESS_TIMING);
      }}
      style={{ opacity: isDisabled && !isSubmitting ? 0.6 : 1 }}
      testID={testID}
    >
      <Animated.View style={[styles.cta, { backgroundColor: theme.ctaFill }, pressStyle]}>
        {isSubmitting ? (
          <ActivityIndicator color={theme.ctaText} size="small" />
        ) : (
          <Text style={[styles.ctaLabel, { color: theme.ctaText }]}>{label}</Text>
        )}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
  },
  headerButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  headerSpacer: {
    width: 40,
  },
  group: {
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "500",
    letterSpacing: 0.1,
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 4,
  },
  photoTextShadow: {
    textShadowColor: "rgba(0, 0, 0, 0.6)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  field: {
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
  },
  inputField: {
    minHeight: 52,
    alignItems: "center",
  },
  noteField: {
    minHeight: 54,
    paddingTop: 15,
    paddingBottom: 14,
    alignItems: "flex-start",
  },
  noteIcon: {
    marginTop: 1,
  },
  input: {
    flex: 1,
    fontSize: 16,
    fontWeight: "500",
    paddingVertical: 0,
    includeFontPadding: false,
  },
  noteInput: {
    lineHeight: 21,
    textAlignVertical: "top",
  },
  hero: {
    alignItems: "center",
  },
  amountRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  amountPrefix: {
    fontSize: 54,
    fontWeight: "700",
    letterSpacing: -1.5,
    marginRight: 6,
    includeFontPadding: false,
  },
  amountInput: {
    flexShrink: 1,
    fontSize: 54,
    fontWeight: "700",
    letterSpacing: -1.5,
    fontVariant: ["tabular-nums"],
    textAlign: "left",
    paddingVertical: 0,
    paddingHorizontal: 0,
    includeFontPadding: false,
  },
  amountMeasure: {
    position: "absolute",
    top: 0,
    left: 0,
    opacity: 0,
    fontSize: 54,
    fontWeight: "700",
    letterSpacing: -1.5,
    fontVariant: ["tabular-nums"],
    includeFontPadding: false,
  },
  mxnPill: {
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  amountHint: {
    marginTop: 12,
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  mxnLabel: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 1.4,
  },
  quickRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  selectablePill: {
    flexGrow: 1,
    maxWidth: "100%",
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  selectableLabel: {
    textAlign: "center",
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  cta: {
    minHeight: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  ctaLabel: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
});
