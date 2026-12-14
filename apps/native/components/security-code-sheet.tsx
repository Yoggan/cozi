import { api } from "@cozi/backend/convex/_generated/api";
import { useAction, useQuery } from "convex/react";
import {
  BottomSheet,
  Button,
  Input,
  Label,
  Spinner,
  Text,
  TextField,
  useThemeColor,
  useToast,
} from "heroui-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Icon } from "@/components/icon";
import { getErrorMessage } from "@/lib/errors";

type SheetMode = "confirm" | "change";

type Step = "phone" | "code";

type Purpose = "bankAccount" | "enroll" | "currentPhone" | "newPhone";

/** Pide el código SMS del teléfono de seguridad antes de tocar la cuenta bancaria. */
export function SecurityCodeSheet({
  visible,
  mode,
  onClose,
  onVerified,
}: {
  visible: boolean;
  mode: SheetMode;
  onClose: () => void;
  onVerified: () => Promise<void> | void;
}) {
  const status = useQuery(api.securityPhone.status, {});
  const sendSecurityCode = useAction(api.securityPhone.sendCode);
  const verifySecurityCode = useAction(api.securityPhone.verifyCode);
  const { toast } = useToast();
  const muted = useThemeColor("muted");

  const [manualStep, setManualStep] = useState<Step | null>(null);
  const [manualPurpose, setManualPurpose] = useState<Purpose | null>(null);
  const [phone, setPhone] = useState("");
  const [sentPhone, setSentPhone] = useState<string | null>(null);
  const [sentMasked, setSentMasked] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // isBusy only lands after a render; the ref stops a same-frame double tap.
  const busyRef = useRef(false);
  // Bumped on every close, so a verify that resolves after dismissal does nothing.
  const sessionRef = useRef(0);
  const openedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasPhone = Boolean(status?.maskedPhone);
  const step = manualStep ?? (hasPhone ? "code" : "phone");

  const purpose =
    manualPurpose ?? (hasPhone ? (mode === "change" ? "currentPhone" : "bankAccount") : "enroll");

  const maskedPhone = sentMasked ?? status?.maskedPhone ?? null;

  const sendCode = useCallback(
    async (nextPurpose: Purpose, phoneNumber?: string) => {
      if (busyRef.current) {
        return false;
      }

      busyRef.current = true;
      setIsBusy(true);
      setSendError(null);

      const session = sessionRef.current;

      try {
        const result = await sendSecurityCode(
          phoneNumber ? { purpose: nextPurpose, phone: phoneNumber } : { purpose: nextPurpose },
        );

        if (session !== sessionRef.current) {
          return false;
        }

        setManualPurpose(nextPurpose);
        setSentPhone(phoneNumber ?? null);
        setSentMasked(result.maskedPhone);
        setCode("");
        setManualStep("code");

        return true;
      } catch (error) {
        if (session === sessionRef.current) {
          setSendError(getErrorMessage(error, "No pudimos mandar el código. Intenta de nuevo."));
        }

        return false;
      } finally {
        busyRef.current = false;
        setIsBusy(false);
      }
    },
    [sendSecurityCode],
  );

  useEffect(() => {
    if (!visible) {
      openedRef.current = false;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      return;
    }

    if (openedRef.current || status === undefined) {
      return;
    }

    openedRef.current = true;

    if (!status.maskedPhone) {
      return;
    }

    // Next tick: sending sets state, which must not run while the effect commits.
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void sendCode(mode === "change" ? "currentPhone" : "bankAccount");
    }, 0);
  }, [visible, status, mode, sendCode]);

  function handleClose() {
    sessionRef.current += 1;
    busyRef.current = false;

    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    setManualStep(null);
    setManualPurpose(null);
    setPhone("");
    setSentPhone(null);
    setSentMasked(null);
    setCode("");
    setIsBusy(false);
    setSendError(null);
    onClose();
  }

  function handlePhoneContinue() {
    const digits = phone.replaceAll(/\D/g, "");

    if (digits.length !== 10) {
      toast.show({ variant: "danger", label: "Escribe un celular de 10 dígitos" });

      return;
    }

    void sendCode(purpose, digits);
  }

  async function handleResend() {
    const retrying = sendError !== null;

    const sent = await sendCode(
      purpose,
      purpose === "enroll" || purpose === "newPhone" ? (sentPhone ?? undefined) : undefined,
    );

    if (sent && !retrying) {
      toast.show({ variant: "success", label: "Listo, te mandamos otro código" });
    }
  }

  async function handleVerify() {
    if (code.length !== 6 || busyRef.current) {
      return;
    }

    busyRef.current = true;
    setIsBusy(true);

    const session = sessionRef.current;

    try {
      await verifySecurityCode(
        purpose === "enroll" || purpose === "newPhone"
          ? { purpose, phone: sentPhone ?? undefined, code }
          : { purpose, code },
      );

      if (session !== sessionRef.current) {
        return;
      }

      if (mode === "confirm") {
        try {
          await onVerified();
        } catch (error) {
          toast.show({
            variant: "danger",
            label: getErrorMessage(error, "No pudimos completar el cambio"),
          });
        }

        handleClose();

        return;
      }

      if (purpose === "currentPhone") {
        setManualPurpose("newPhone");
        setCode("");
        setPhone("");
        setManualStep("phone");

        return;
      }

      toast.show({
        variant: "success",
        label:
          purpose === "enroll"
            ? "Listo, guardamos tu teléfono de seguridad"
            : "Listo, cambiamos tu teléfono de seguridad",
      });
      handleClose();
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos confirmar el código"),
      });
      setCode("");
    } finally {
      if (session === sessionRef.current) {
        busyRef.current = false;
        setIsBusy(false);
      }
    }
  }

  const title = (() => {
    if (step === "phone") {
      return purpose === "newPhone" ? "Tu nuevo celular" : "Protege tu cuenta";
    }

    if (mode === "change" && purpose === "currentPhone") {
      return "Confirma que eres tú";
    }

    return "Escribe el código";
  })();

  const body = (() => {
    if (sendError) {
      return sendError;
    }

    if (step === "phone") {
      return purpose === "newPhone"
        ? "Escribe el número al que quieres recibir tus códigos."
        : "Agrega un celular para proteger tu cuenta. Ahí te llegarán los códigos para cambiar dónde recibes tu dinero.";
    }

    // Until a send resolves there is no code to claim.
    return sentMasked
      ? `Te mandamos un código al ${sentMasked}.`
      : `Mandando el código al ${maskedPhone ?? "tu celular"}…`;
  })();

  const submitLabel =
    step === "phone"
      ? "Mandar código"
      : mode === "confirm"
        ? "Confirmar"
        : purpose === "currentPhone"
          ? "Continuar"
          : "Guardar";

  return (
    <BottomSheet
      isOpen={visible}
      onOpenChange={(open) => {
        if (!open) {
          handleClose();
        }
      }}
    >
      <BottomSheet.Portal>
        <BottomSheet.Overlay />
        <BottomSheet.Content keyboardBehavior="extend">
          {status === undefined ? (
            <View className="items-center py-8">
              <Spinner accessibilityLabel="Consultando el teléfono de seguridad" />
            </View>
          ) : (
            <View className="gap-5">
              <View className="items-center gap-2">
                <View className="h-12 w-12 items-center justify-center rounded-full bg-surface-secondary">
                  <Icon
                    name={maskedPhone ? "shield-checkmark" : "shield-checkmark-outline"}
                    size={24}
                    color={muted}
                  />
                </View>
                <BottomSheet.Title className="text-center text-lg font-semibold">
                  {title}
                </BottomSheet.Title>
                <BottomSheet.Description
                  accessibilityLiveRegion="polite"
                  className="text-center text-sm text-muted"
                >
                  {body}
                </BottomSheet.Description>
              </View>

              {step === "phone" ? (
                <TextField>
                  <Label>Celular (10 dígitos)</Label>
                  <Input
                    accessibilityLabel="Celular (10 dígitos)"
                    value={phone}
                    onChangeText={(value) => setPhone(value.replaceAll(/\D/g, "").slice(0, 10))}
                    placeholder="5512345678"
                    keyboardType="number-pad"
                    maxLength={10}
                    textContentType="telephoneNumber"
                    autoComplete="tel"
                    testID="security-phone-input"
                  />
                </TextField>
              ) : (
                <TextField>
                  <Label>Código de 6 dígitos</Label>
                  <Input
                    accessibilityLabel="Código de 6 dígitos"
                    value={code}
                    onChangeText={(value) => setCode(value.replaceAll(/\D/g, "").slice(0, 6))}
                    placeholder="000000"
                    keyboardType="number-pad"
                    maxLength={6}
                    textContentType="oneTimeCode"
                    autoComplete="sms-otp"
                    testID="security-code-input"
                  />
                </TextField>
              )}

              {mode === "change" && step === "code" && purpose === "currentPhone" ? (
                <Text className="-mt-2 text-center text-xs text-muted">
                  ¿Ya no tienes ese número? Escríbenos a soporte.
                </Text>
              ) : null}

              <View className="gap-3">
                <Button
                  onPress={() => {
                    if (step === "phone") {
                      handlePhoneContinue();
                    } else {
                      void handleVerify();
                    }
                  }}
                  accessibilityLabel={isBusy ? "Espera un momento…" : submitLabel}
                  accessibilityState={{ busy: isBusy }}
                  isDisabled={isBusy}
                  testID="security-code-submit"
                >
                  {isBusy ? (
                    <Spinner size="sm" color="default" />
                  ) : (
                    <Button.Label>{submitLabel}</Button.Label>
                  )}
                </Button>

                {step === "code" ? (
                  <Button
                    className="min-h-12"
                    variant="ghost"
                    size="sm"
                    isDisabled={isBusy}
                    onPress={handleResend}
                  >
                    <Button.Label>
                      {sendError ? "Intentar de nuevo" : "Reenviar código"}
                    </Button.Label>
                  </Button>
                ) : null}
              </View>
            </View>
          )}
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  );
}
