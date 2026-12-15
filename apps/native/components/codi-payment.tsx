import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import type { CodiPresentation } from "@cozi/backend/convex/lib/codiPresentation";
import { codiPresentationAt } from "@cozi/backend/convex/lib/codiPresentationDeadline";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { DEFAULT_EXPIRY_MINUTES } from "@cozi/backend/convex/lib/expiry";
import { useAction, useMutation } from "convex/react";
import { merchantQr } from "@cozi/backend/convex/lib/merchantQr";
import { Image } from "expo-image";
import { Button, Input, Label, Spinner, Text, TextField, useToast } from "heroui-native";
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, AppState, Platform, View } from "react-native";

import { useProfile } from "@/contexts/profile-context";
import { getErrorMessage } from "@/lib/errors";

const PENDING_CONFIRMATION = "El pago sigue pendiente de confirmación.";

/** Cobra una orden por CoDi con el estado autorizado por el servidor. */
export function CodiPayment({
  orderId,
  state,
  isPayer = false,
  canScan = false,
}: {
  orderId: Id<"orders">;
  state: CodiPresentation;
  isPayer?: boolean;
  canScan?: boolean;
}) {
  const createCodiCharge = useAction(api.pey.actions.createCodiCharge);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);
  const profile = useProfile();
  const { toast } = useToast();
  const [method, setMethod] = useState<"qr" | "push" | "scan">("qr");
  const prepare = useMutation(api.orders.prepareMerchantQr);
  const [token, setToken] = useState<string>();
  const image = useMemo(() => (token ? codiQrImage(merchantQr(token), qrcode) : null), [token]);

  // Perfil guarda E.164 (+52...); CoDi pide los 10 dígitos nacionales.
  const [phone, setPhone] = useState(() =>
    isPayer ? (profile.phone?.replaceAll(/\D/g, "").slice(-10) ?? "") : "",
  );

  const [pending, setPending] = useState(false);
  const [checkedPaymentId, setCheckedPaymentId] = useState<Id<"payments"> | null>(null);

  async function run(action: () => Promise<void>, fallback: string) {
    setPending(true);

    try {
      await action();
    } catch (error) {
      toast.show({ variant: "danger", label: getErrorMessage(error, fallback) });
    } finally {
      setPending(false);
    }
  }

  const [presentationTime, setPresentationTime] = useState(() => Date.now());
  const visible = codiPresentationAt(state, presentationTime);
  const activePayment = visible.kind === "active" ? visible : null;
  const expiry = activePayment?.expiresAt;
  const qrString = activePayment?.qrString;

  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);
  const qrImageUrl = generatedQr ?? activePayment?.qrImageUrl;
  const waitingFor = visible.kind === "confirming" ? visible.paymentId : null;

  function verifyPayment(paymentId: Id<"payments">) {
    setCheckedPaymentId(null);

    return run(async () => {
      const result = await refreshPayment({ paymentId });

      if (result.status === "pending" || result.status === "processing") {
        setCheckedPaymentId(paymentId);

        if (Platform.OS === "ios") {
          AccessibilityInfo.announceForAccessibility(PENDING_CONFIRMATION);
        }
      }
    }, "No pudimos verificar el pago. Intenta de nuevo.");
  }

  useEffect(() => {
    if (!expiry) {
      return;
    }

    const updateClock = () => setPresentationTime(Date.now());
    const timer = setTimeout(updateClock, Math.max(0, expiry - Date.now()));

    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") {
        updateClock();
      }
    });

    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [expiry]);

  // Late settlement can arrive after the screen opened: keep asking Pey while it is unresolved.
  useEffect(() => {
    if (!waitingFor) {
      return;
    }

    const refresh = () => void refreshPayment({ paymentId: waitingFor }).catch(() => undefined);

    refresh();
    const timer = setInterval(refresh, 15_000);

    return () => clearInterval(timer);
  }, [waitingFor, refreshPayment]);

  if (waitingFor) {
    return (
      <View className="gap-3">
        <Text className="text-center text-sm font-semibold text-foreground">
          Pago anterior por confirmar
        </Text>
        <Text className="text-center text-sm text-muted">
          Un pago de este cobro todavía podría confirmarse. No generes otro cobro ni pidas que
          paguen de nuevo: seguimos revisando con Pey y aquí aparecerá la confirmación.
        </Text>
        <Text className="text-center text-xs text-muted">
          Si pasa mucho tiempo sin confirmación, contacta a soporte de Cozi.
        </Text>
        <Button
          className="self-stretch"
          variant="secondary"
          isDisabled={pending}
          onPress={() => verifyPayment(waitingFor)}
        >
          {pending ? (
            <Spinner size="sm" color="default" />
          ) : (
            <Button.Label>Verificar pago</Button.Label>
          )}
        </Button>
        {checkedPaymentId === waitingFor && !pending ? (
          <Text accessibilityLiveRegion="polite" className="text-center text-sm text-muted">
            {PENDING_CONFIRMATION}
          </Text>
        ) : null}
      </View>
    );
  }

  if (activePayment) {
    return (
      <View className="items-center gap-3">
        <Text accessibilityLiveRegion="polite" className="text-center text-sm font-semibold">
          {activePayment.processing ? "Confirmando pago" : "Pago pendiente"}
        </Text>
        {activePayment.processing ? (
          <Text className="text-center text-sm text-muted">
            Espera la confirmación del banco antes de volver a pagar.
          </Text>
        ) : qrImageUrl ? (
          <>
            <Image
              source={qrImageUrl}
              accessibilityLabel="Código QR de CoDi para este pago"
              style={{ width: 240, height: 240, borderRadius: 12, backgroundColor: "white" }}
            />
            <Text className="text-center text-sm text-muted">
              Quien paga escanea el código desde su app bancaria.
            </Text>
          </>
        ) : activePayment.method === "codi_push" ? (
          <Text className="text-center text-sm text-muted">
            {isPayer
              ? "Abre la notificación de tu banco y autoriza el pago."
              : "Espera a que quien paga confirme la solicitud en su banco."}
          </Text>
        ) : (
          <Text className="text-center text-sm text-muted">Estamos preparando el pago.</Text>
        )}
        <Button
          className="self-stretch"
          variant="secondary"
          isDisabled={pending}
          onPress={() => verifyPayment(activePayment.paymentId)}
        >
          {pending ? (
            <Spinner size="sm" color="default" />
          ) : (
            <Button.Label>Verificar pago</Button.Label>
          )}
        </Button>
        {checkedPaymentId === activePayment.paymentId && !pending ? (
          <Text accessibilityLiveRegion="polite" className="text-center text-sm text-muted">
            {PENDING_CONFIRMATION}
          </Text>
        ) : null}
      </View>
    );
  }

  if (state.kind !== "charge") {
    return null;
  }

  const { renew, previous } = state;
  const selectedMethod = method === "scan" && (!canScan || renew) ? "qr" : method;
  const validPhone = /^\d{10}$/.test(phone);

  return (
    <View className="gap-3">
      {!renew && previous ? (
        <Text accessibilityLiveRegion="polite" className="text-sm font-semibold text-foreground">
          {previous === "failed" ? "El intento anterior falló." : "El intento anterior expiró."}
        </Text>
      ) : null}
      <View className="flex-row gap-2">
        <Button
          className="flex-1"
          variant={selectedMethod === "qr" ? "primary" : "secondary"}
          onPress={() => setMethod("qr")}
        >
          <Button.Label>Código QR</Button.Label>
        </Button>
        <Button
          className="flex-1"
          variant={selectedMethod === "push" ? "primary" : "secondary"}
          onPress={() => setMethod("push")}
        >
          <Button.Label>Al celular</Button.Label>
        </Button>
        {canScan && !renew && (
          <Button
            className="flex-1"
            variant={selectedMethod === "scan" ? "primary" : "secondary"}
            onPress={() => setMethod("scan")}
          >
            <Button.Label>QR Cozi</Button.Label>
          </Button>
        )}
      </View>
      {selectedMethod === "scan" ? (
        <View className="items-center gap-3">
          <Text className="text-center text-sm text-muted">
            Tu cliente abre Cozi, toca Escanear y confirma el pago en su banco.
          </Text>
          {image ? (
            <Image
              source={image}
              accessibilityLabel="QR Cozi del pedido"
              style={{ width: 240, height: 240 }}
            />
          ) : (
            <Button
              isDisabled={pending}
              onPress={() =>
                run(
                  async () => setToken(await prepare({ orderId })),
                  "No pudimos mostrar el QR Cozi.",
                )
              }
            >
              <Button.Label>Mostrar QR Cozi</Button.Label>
            </Button>
          )}
        </View>
      ) : (
        <>
          <Text className="text-sm text-muted">
            {selectedMethod === "qr"
              ? "Quien paga escanea el código desde su app bancaria."
              : "Quien paga recibe una solicitud CoDi en su app bancaria y la confirma ahí."}
          </Text>
          {selectedMethod === "push" ? (
            <TextField>
              <Label>Celular de quien paga</Label>
              <Input
                accessibilityLabel="Celular de quien paga"
                value={phone}
                onChangeText={(value) => setPhone(value.replaceAll(/\D/g, "").slice(0, 10))}
                placeholder="10 dígitos"
                keyboardType="phone-pad"
                maxLength={10}
              />
            </TextField>
          ) : null}
          <Button
            isDisabled={pending || (selectedMethod === "push" && !validPhone)}
            onPress={() =>
              run(async () => {
                await createCodiCharge({
                  orderId,
                  method: selectedMethod,
                  supportsQrString: true,
                  payerPhone: selectedMethod === "push" ? phone : undefined,
                  expiresInMinutes: renew ? DEFAULT_EXPIRY_MINUTES : undefined,
                });
              }, "No pudimos generar el cobro CoDi")
            }
          >
            {pending ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>
                {renew
                  ? "Renovar cobro"
                  : selectedMethod === "qr"
                    ? "Mostrar QR"
                    : "Enviar cobro CoDi"}
              </Button.Label>
            )}
          </Button>
        </>
      )}
    </View>
  );
}
