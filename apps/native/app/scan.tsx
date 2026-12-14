import { api } from "@cozi/backend/convex/_generated/api";
import { readMerchantQr } from "@cozi/backend/convex/lib/merchantQr";
import { useAction, useQuery } from "convex/react";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Redirect, useRouter, useIsFocused } from "expo-router";
import { Button, Spinner, Text } from "heroui-native";
import { useRef, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { formatMxn } from "@/lib/money";
import { getErrorMessage } from "@/lib/errors";

export default function Scan() {
  const router = useRouter();
  const focused = useIsFocused();
  const [permission, request] = useCameraPermissions();
  const [value, setValue] = useState("");
  const [failed, setFailed] = useState(false);
  const scanned = useRef(false);
  const [pending, setPending] = useState(false);
  const [verify, setVerify] = useState(false);
  const [error, setError] = useState("");
  const token = readMerchantQr(value);
  const preview = useQuery(api.pey.queries.previewMerchantQr, token ? { token } : "skip");
  const pay = useAction(api.pey.actions.payMerchantQr);

  async function confirm() {
    if (!token || preview?.kind !== "ready" || !preview.lastFour || pending) {
      return;
    }

    setPending(true);
    setError("");

    try {
      await pay({
        token,
        totalCents: preview.totalCents,
        lastFour: preview.lastFour,
        merchant: preview.merchant,
      });
    } catch (error_) {
      setError(getErrorMessage(error_, "Revisa el estado del pedido antes de intentar de nuevo."));
    } finally {
      setPending(false);
    }
  }

  if (preview?.kind === "claimed") {
    return (
      <Redirect href={{ pathname: "/order/[publicId]", params: { publicId: preview.publicId } }} />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background">
      <ScrollView contentContainerClassName="gap-5 px-4 py-6">
        <Text className="text-3xl font-bold">{value ? "Revisa tu pago" : "Escanear QR Cozi"}</Text>
        {!value ? (
          <>
            <Text className="text-muted">
              Centra el QR Cozi del negocio en el recuadro. Los códigos CoDi se escanean desde tu
              banco.
            </Text>
            {!permission ? (
              <Spinner />
            ) : !permission.granted ? (
              <Button
                onPress={() =>
                  permission.canAskAgain ? void request() : void Linking.openSettings()
                }
              >
                <Button.Label>
                  {permission.canAskAgain
                    ? "Permitir acceso a la cámara"
                    : "Abrir ajustes de cámara"}
                </Button.Label>
              </Button>
            ) : failed ? (
              <Text>No pudimos abrir la cámara. Vuelve a intentarlo.</Text>
            ) : (
              focused && (
                <View className="aspect-square overflow-hidden rounded-3xl">
                  <CameraView
                    style={{ flex: 1 }}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                    onMountError={() => setFailed(true)}
                    onBarcodeScanned={({ data }) => {
                      if (!data || scanned.current) {
                        return;
                      }

                      scanned.current = true;
                      setValue(data);
                    }}
                  />
                </View>
              )
            )}
          </>
        ) : !token || preview === null ? (
          <Text>Este QR no está disponible para ti. Pide al negocio el QR Cozi de tu pedido.</Text>
        ) : !preview ? (
          <Spinner />
        ) : (
          <>
            <View className="items-center gap-2 rounded-3xl bg-surface p-6">
              <Text
                className="text-4xl font-bold tabular-nums"
                adjustsFontSizeToFit
                numberOfLines={1}
              >
                {formatMxn(preview.totalCents)}
              </Text>
              <Text className="text-lg font-semibold">{preview.merchant}</Text>
              <Text className="text-muted">MXN · CoDi</Text>
            </View>
            {preview.lastFour ? (
              <>
                <Text>
                  Autoriza el pago en tu banco. Tu celular terminado en {preview.lastFour} debe
                  estar registrado en CoDi.
                </Text>
                <Button isDisabled={pending} onPress={confirm}>
                  {pending ? (
                    <Spinner />
                  ) : (
                    <Button.Label>Pagar {formatMxn(preview.totalCents)}</Button.Label>
                  )}
                </Button>
              </>
            ) : (
              <Button onPress={() => setVerify(true)}>
                <Button.Label>Verifica tu celular</Button.Label>
              </Button>
            )}
            {error ? (
              <Text accessibilityRole="alert" className="text-danger">
                {error}
              </Text>
            ) : null}
          </>
        )}
        {value || failed ? (
          <Button
            variant="secondary"
            isDisabled={pending}
            onPress={() => {
              scanned.current = false;
              setValue("");
              setFailed(false);
              setError("");
            }}
          >
            <Button.Label>Volver a escanear</Button.Label>
          </Button>
        ) : null}
        <Button variant="ghost" onPress={() => router.back()}>
          <Button.Label>Volver</Button.Label>
        </Button>
      </ScrollView>
      <SecurityCodeSheet
        visible={verify}
        mode="change"
        onClose={() => setVerify(false)}
        onVerified={() => setVerify(false)}
      />
    </SafeAreaView>
  );
}
