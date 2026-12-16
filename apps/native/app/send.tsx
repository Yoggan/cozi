import { api } from "@cozi/backend/convex/_generated/api";
import { MIN_P2P_AMOUNT_CENTS, p2pAmountProblem } from "@cozi/backend/convex/lib/p2pAmount";
import { Icon } from "@/components/icon";
import type { IconName } from "@/components/icon";
import { useMutation, useQuery } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import Animated, { FadeInDown } from "react-native-reanimated";
import { formatMxn } from "@/lib/money";
import { StatusBar } from "expo-status-bar";
import { useToast } from "heroui-native";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Pressable, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ContactSuggestions } from "@/components/contact-suggestions";
import {
  GlassField,
  HeroAmount,
  PaymentHeader,
  PrimaryPillButton,
  QuickAmountPicker,
  usePaymentTheme,
} from "@/components/payment-controls";
import { ThemeBackdrop } from "@/components/theme-backdrop";
import { getErrorMessage } from "@/lib/errors";
import { firstParam } from "@/lib/search-params";
import { INVALID_AMOUNT, centsFromInput } from "../../shared/amount";

type RecipientLookup = {
  displayName: string;
  isSelf: boolean;
  canReceive: boolean;
};

type RecipientStatus = {
  tone: "success" | "warning" | "danger";
  icon: IconName;
  label: string;
};

function getRecipientStatus(
  cleanHandle: string,
  lookup: RecipientLookup | null | undefined,
): RecipientStatus | null {
  if (cleanHandle.length < 3 || lookup === undefined) {
    return null;
  }

  if (lookup === null) {
    return { tone: "danger", icon: "alert-circle", label: "No encontramos ese @handle" };
  }

  if (lookup.isSelf) {
    return {
      tone: "warning",
      icon: "person-circle-outline",
      label: "Ese eres tú. Escribe otro @handle.",
    };
  }

  if (!lookup.canReceive) {
    return {
      tone: "danger",
      icon: "alert-circle",
      label: `${lookup.displayName} aún no puede recibir pagos`,
    };
  }

  return {
    tone: "success",
    icon: "checkmark-circle",
    label: `Para ${lookup.displayName}`,
  };
}

function RecipientBadge({ status }: { status: RecipientStatus }) {
  const theme = usePaymentTheme();

  useEffect(() => {
    AccessibilityInfo.announceForAccessibilityWithOptions(status.label, { queue: true });
  }, [status.label]);

  const palette = {
    success: { fill: theme.successFill, border: theme.successBorder, text: theme.successText },
    warning: { fill: theme.warningFill, border: theme.warningBorder, text: theme.warningText },
    danger: { fill: theme.dangerFill, border: theme.dangerBorder, text: theme.dangerText },
  }[status.tone];

  return (
    <View
      style={{
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
        backgroundColor: palette.fill,
        borderColor: palette.border,
      }}
    >
      <Icon name={status.icon} size={13} color={palette.text} />
      <Text
        accessibilityLiveRegion="polite"
        style={{
          flexShrink: 1,
          color: palette.text,
          fontSize: 13,
          fontWeight: "600",
          letterSpacing: 0.1,
        }}
      >
        {status.label}
      </Text>
    </View>
  );
}

export default function SendScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ handle?: string }>();
  const initialHandle = firstParam(params.handle);
  const { toast } = useToast();
  const insets = useSafeAreaInsets();
  const theme = usePaymentTheme();
  const createTransfer = useMutation(api.p2p.createTransfer);
  const saveContact = useMutation(api.contacts.save);
  const contactData = useQuery(api.contacts.suggestions);

  const contacts = contactData
    ? [...contactData.saved, ...contactData.recent].filter((contact) => contact.canSend)
    : [];

  const [recipient, setRecipient] = useState(initialHandle?.replace(/^@/, "") ?? "");
  const [amountText, setAmountText] = useState("");
  const [note, setNote] = useState("");
  const [completed, setCompleted] = useState<{ amountCents: number; handle: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingContact, setIsSavingContact] = useState(false);
  const [handleFocused, setHandleFocused] = useState(false);
  const [suppressSuggestions, setSuppressSuggestions] = useState(false);

  const amountCents = centsFromInput(amountText);
  const cleanRecipient = recipient.replace(/^@/, "").replaceAll(/\s/g, "").toLowerCase();

  const recipientLookup = useQuery(
    api.users.findByHandle,
    cleanRecipient.length >= 3 ? { handle: cleanRecipient } : "skip",
  );

  const status = getRecipientStatus(cleanRecipient, recipientLookup);
  const savedContact = contactData?.saved.find((contact) => contact.handle === cleanRecipient);
  const showSuggestions = handleFocused && !suppressSuggestions && contacts.length > 0;

  const recipientEligible = recipientLookup?.canReceive === true && !recipientLookup.isSelf;
  const minimumCents = recipientLookup?.sendMinimumCents ?? MIN_P2P_AMOUNT_CENTS;
  let amountError: string | null = null;

  if (amountCents !== null) {
    amountError = p2pAmountProblem(amountCents, minimumCents);
  } else if (amountText.trim()) {
    amountError = INVALID_AMOUNT;
  }

  const canSubmit =
    recipientEligible && amountCents !== null && amountError === null && !isSubmitting;

  function handleRecipientChange(value: string) {
    setRecipient(value);
    setSuppressSuggestions(false);
  }

  function selectSuggestion(contact: { handle: string }) {
    setRecipient(contact.handle);
    setSuppressSuggestions(true);
  }

  async function handleSaveContact() {
    if (!recipientLookup || recipientLookup.isSelf || isSavingContact) {
      return;
    }

    setIsSavingContact(true);

    try {
      await saveContact({ handle: cleanRecipient });
      toast.show({ variant: "success", label: "Contacto guardado" });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos guardar el contacto"),
      });
    } finally {
      setIsSavingContact(false);
    }
  }

  async function handleSubmit() {
    if (amountCents === null || cleanRecipient.length < 3) {
      return;
    }

    setIsSubmitting(true);

    try {
      const order = await createTransfer({
        recipientHandle: cleanRecipient,
        amountCents,
        note: note.trim() || undefined,
      });

      if (order.simulated) {
        setCompleted({ amountCents: order.amountCents, handle: cleanRecipient });

        return;
      }

      router.replace({
        pathname: "/order/[publicId]",
        params: { publicId: order.publicId },
      });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos iniciar el envío"),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  if (completed) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: theme.background,
          padding: 24,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <Animated.View
          entering={FadeInDown.duration(300)}
          style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}
        >
          <Icon name="checkmark-circle" size={64} color={theme.successText} />
          <Text
            accessibilityRole="header"
            style={{ color: theme.text, fontSize: 24, fontWeight: "600" }}
          >
            Listo
          </Text>
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={{ color: theme.text, fontSize: 42, fontWeight: "700" }}
          >
            {formatMxn(completed.amountCents)}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 18 }}>Para @{completed.handle}</Text>
        </Animated.View>
        <PrimaryPillButton
          isDisabled={false}
          isSubmitting={false}
          label="Volver al inicio"
          onPress={() => router.replace("/(app)")}
        />
      </View>
    );
  }

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.isImmersive ? theme.baseColor : theme.background }}
    >
      <StatusBar style={theme.dark ? "light" : "dark"} />
      {theme.isImmersive && theme.backdrop ? (
        <ThemeBackdrop backdrop={theme.backdrop} height={420} />
      ) : null}

      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
        <View style={{ width: "100%", maxWidth: 460, alignSelf: "center" }}>
          <PaymentHeader modal title="Enviar dinero" onBack={() => router.back()} />
        </View>
      </View>

      <KeyboardAwareScrollView
        bottomOffset={24}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 20,
          paddingTop: 20,
          paddingBottom: Math.max(insets.bottom, 20) + 8,
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      >
        <View style={{ flexGrow: 1, width: "100%", maxWidth: 460, alignSelf: "center" }}>
          <View style={{ gap: 22 }}>
            <View style={{ gap: 8 }}>
              <GlassField
                autoCapitalize="none"
                autoCorrect={false}
                icon="at"
                label="Para"
                hint={status ? undefined : "Ejemplo: @sergio"}
                onChangeText={handleRecipientChange}
                onFocusChange={setHandleFocused}
                placeholder="ej. sergio"
                value={recipient}
              />
              {showSuggestions ? (
                <ContactSuggestions
                  contacts={contacts}
                  onSelect={selectSuggestion}
                  query={cleanRecipient}
                />
              ) : null}
              {status || savedContact ? (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                >
                  {status ? <RecipientBadge status={status} /> : null}
                  {savedContact ? (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: theme.successBorder,
                        backgroundColor: theme.successFill,
                      }}
                    >
                      <Icon name="bookmark" size={13} color={theme.successText} />
                      <Text style={{ color: theme.successText, fontSize: 12, fontWeight: "600" }}>
                        Guardado
                      </Text>
                    </View>
                  ) : recipientLookup && !recipientLookup.isSelf ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ busy: isSavingContact, disabled: isSavingContact }}
                      accessibilityLabel="Guardar contacto"
                      disabled={isSavingContact}
                      onPress={handleSaveContact}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: theme.pillBorder,
                        backgroundColor: theme.pillFill,
                        opacity: pressed || isSavingContact ? 0.6 : 1,
                      })}
                    >
                      <Icon name="bookmark-outline" size={13} color={theme.textMuted} />
                      <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: "600" }}>
                        {isSavingContact ? "Guardando…" : "Guardar"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>

            <HeroAmount
              value={amountText}
              onChangeText={setAmountText}
              kind="send"
              amountCents={amountCents}
              minimumCents={recipientEligible ? minimumCents : undefined}
              problem={amountError}
            />
            <QuickAmountPicker
              amountCents={amountCents}
              onSelect={(amount) => setAmountText(String(amount))}
            />
            <GlassField
              icon="chatbubble-outline"
              label="Nota (opcional)"
              multiline
              onChangeText={setNote}
              placeholder="Renta, comida, regalo..."
              value={note}
            />
          </View>

          <View style={{ marginTop: "auto", paddingTop: 28 }}>
            <PrimaryPillButton
              isDisabled={!canSubmit}
              isSubmitting={isSubmitting}
              label="Continuar"
              onPress={handleSubmit}
            />
            <Text
              style={{
                marginTop: 14,
                textAlign: "center",
                color: theme.caption,
                fontSize: 12,
                lineHeight: 18,
              }}
            >
              {recipientLookup && !recipientLookup.isSelf
                ? recipientLookup.canReceive
                  ? `Revisa el monto y confirma que quieres enviar a @${cleanRecipient}.`
                  : "Cuando active su cuenta receptora podrás enviarle dinero por CoDi."
                : "Pagos directos por CoDi."}
            </Text>
          </View>
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}
