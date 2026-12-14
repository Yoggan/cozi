import { api } from "@cozi/backend/convex/_generated/api";
import { DEFAULT_EXPIRY_MINUTES, expiryOptions } from "@cozi/backend/convex/lib/expiry";
import { MIN_P2P_AMOUNT_CENTS, p2pAmountProblem } from "@cozi/backend/convex/lib/p2pAmount";
import { Icon } from "@/components/icon";
import { useMutation, useQuery } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useToast } from "heroui-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ContactSuggestions } from "@/components/contact-suggestions";
import {
  GlassField,
  HeroAmount,
  PaymentHeader,
  PrimaryPillButton,
  QuickAmountPicker,
  SelectablePill,
  usePaymentTheme,
} from "@/components/payment-controls";
import { ThemeBackdrop } from "@/components/theme-backdrop";
import { useProfile } from "@/contexts/profile-context";
import { canCheckOwnership } from "@/lib/bank-account-state";
import { getErrorMessage } from "@/lib/errors";
import { receivingAccountGuidance } from "../../shared/transfer-guidance";
import { firstParam } from "@/lib/search-params";
import { INVALID_AMOUNT, centsFromInput } from "../../shared/amount";

export default function RequestScreen() {
  const profile = useProfile();
  const router = useRouter();
  const params = useLocalSearchParams<{ handle?: string }>();
  const initialHandle = firstParam(params.handle);
  const { toast } = useToast();
  const insets = useSafeAreaInsets();
  const theme = usePaymentTheme();
  const createRequest = useMutation(api.p2p.createRequest);
  const contactData = useQuery(api.contacts.suggestions);
  const contacts = contactData ? [...contactData.saved, ...contactData.recent] : [];
  const bankAccounts = useQuery(api.users.listBankAccounts);
  const ownershipPending = bankAccounts?.find(canCheckOwnership);

  const account = receivingAccountGuidance(
    profile.hasPendingBankAccount,
    Boolean(ownershipPending),
  );

  const [payer, setPayer] = useState(initialHandle?.replace(/^@/, "") ?? "");
  const [amountText, setAmountText] = useState("");
  const [note, setNote] = useState("");
  const [expiryMinutes, setExpiryMinutes] = useState(DEFAULT_EXPIRY_MINUTES);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [handleFocused, setHandleFocused] = useState(false);
  const [suppressSuggestions, setSuppressSuggestions] = useState(false);

  const amountCents = centsFromInput(amountText);
  let amountError: string | null = null;

  if (amountCents !== null) {
    amountError = p2pAmountProblem(amountCents);
  } else if (amountText.trim()) {
    amountError = INVALID_AMOUNT;
  }

  const cleanPayer = payer.replace(/^@/, "").replaceAll(/\s/g, "").toLowerCase();
  const showSuggestions = handleFocused && !suppressSuggestions && contacts.length > 0;

  const canSubmit =
    profile.hasReceivingAccount && amountCents !== null && amountError === null && !isSubmitting;

  function handlePayerChange(value: string) {
    setPayer(value);
    setSuppressSuggestions(false);
  }

  function selectSuggestion(contact: { handle: string }) {
    setPayer(contact.handle);
    setSuppressSuggestions(true);
  }

  async function handleSubmit() {
    if (amountCents === null) {
      return;
    }

    setIsSubmitting(true);

    try {
      const order = await createRequest({
        payerHandle: cleanPayer || undefined,
        amountCents,
        note: note.trim() || undefined,
        expiresInMinutes: expiryMinutes,
      });

      router.replace({
        pathname: "/order/[publicId]",
        params: { publicId: order.publicId },
      });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos crear el cobro"),
      });
    } finally {
      setIsSubmitting(false);
    }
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
          <PaymentHeader modal title="Cobrar" onBack={() => router.back()} />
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
            {!profile.hasReceivingAccount ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${account.title}. ${account.detail}`}
                accessibilityHint={
                  ownershipPending ? "Abre la comprobación de tu cuenta" : "Abre tu perfil"
                }
                onPress={() => {
                  if (ownershipPending) {
                    router.push({
                      pathname: "/bank-ownership",
                      params: { id: ownershipPending._id },
                    });

                    return;
                  }

                  router.replace("/profile");
                }}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 14,
                  paddingVertical: 13,
                  borderRadius: 18,
                  borderWidth: 1,
                  backgroundColor: theme.warningFill,
                  borderColor: theme.warningBorder,
                  opacity: pressed ? 0.82 : 1,
                })}
              >
                <Icon
                  name={profile.hasPendingBankAccount ? "time-outline" : "alert-circle"}
                  size={20}
                  color={theme.warningText}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontSize: 14, fontWeight: "600" }}>
                    {account.title}
                  </Text>
                  <Text
                    style={{
                      marginTop: 2,
                      color: theme.textMuted,
                      fontSize: 12,
                      lineHeight: 17,
                    }}
                  >
                    {account.detail}
                  </Text>
                </View>
                <Icon name="chevron-forward" size={16} color={theme.icon} />
              </Pressable>
            ) : null}

            <HeroAmount
              value={amountText}
              onChangeText={setAmountText}
              kind="request"
              amountCents={amountCents}
              minimumCents={MIN_P2P_AMOUNT_CENTS}
              problem={amountError}
            />
            <QuickAmountPicker
              amountCents={amountCents}
              onSelect={(amount) => setAmountText(String(amount))}
            />
            <GlassField
              autoCapitalize="none"
              autoCorrect={false}
              icon="at"
              label="Para (opcional)"
              hint={showSuggestions ? undefined : "Déjalo vacío para compartir un enlace."}
              onChangeText={handlePayerChange}
              onFocusChange={setHandleFocused}
              placeholder="ej. sergio"
              value={payer}
            />
            {showSuggestions ? (
              <ContactSuggestions
                contacts={contacts}
                onSelect={selectSuggestion}
                query={cleanPayer}
              />
            ) : null}
            <GlassField
              icon="chatbubble-outline"
              label="Nota (opcional)"
              multiline
              onChangeText={setNote}
              placeholder="Renta, comida, regalo..."
              value={note}
            />

            <View style={{ gap: 10 }}>
              <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: "600" }}>
                Vigencia desde que creas el cobro
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {expiryOptions.map(({ minutes, label }) => (
                  <SelectablePill
                    key={minutes}
                    label={label}
                    selected={minutes === expiryMinutes}
                    onSelect={() => setExpiryMinutes(minutes)}
                  />
                ))}
              </View>
            </View>
          </View>

          <View style={{ marginTop: "auto", paddingTop: 28 }}>
            <PrimaryPillButton
              isDisabled={!canSubmit}
              isSubmitting={isSubmitting}
              label="Crear cobro"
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
              Comparte el enlace por WhatsApp o Instagram. El dinero llega directo a tu cuenta.
            </Text>
          </View>
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}
