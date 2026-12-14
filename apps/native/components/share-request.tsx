import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { useMutation } from "convex/react";
import { Button, Input, Label, Text, TextField, useThemeColor, useToast } from "heroui-native";
import { useState } from "react";
import { Clipboard, Pressable, Share, View } from "react-native";

import { Icon } from "@/components/icon";
import { ActionButton } from "@/components/request-card";
import { cobroUrl } from "@/lib/cobro-links";
import { centsFromInput } from "../../shared/amount";

export function ShareRequest({
  orderId,
  publicId,
  enabled,
  fullTotalCents,
}: {
  orderId: Id<"orders">;
  publicId: string;
  enabled: boolean;
  fullTotalCents: number | null;
}) {
  const enable = useMutation(api.p2p.enablePublicCheckout);
  const correctTotal = useMutation(api.p2p.correctRequestTotal);
  const { toast } = useToast();
  const [total, setTotal] = useState<string>();
  const [showDetails, setShowDetails] = useState(false);
  const muted = useThemeColor("muted");
  const url = cobroUrl(publicId);

  if (!enabled) {
    return (
      <>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showDetails }}
          className="min-h-11 flex-row items-center justify-between"
          onPress={() => setShowDetails(!showDetails)}
        >
          <Text className="text-sm font-semibold text-foreground">Comparte el cobro</Text>
          <View style={{ transform: [{ rotate: showDetails ? "180deg" : "0deg" }] }}>
            <Icon name="chevron-down" size={18} color={muted} />
          </View>
        </Pressable>
        {showDetails ? (
          <Text className="text-xs leading-5 text-muted">
            Genera un enlace para que quien lo reciba pague desde su banco, sin cuenta de Cozi ni
            datos del pagador. Una vez activo, el enlace no se puede desactivar. Si ya mostraste un
            código o enviaste una solicitud de pago para este cobro, no puedes crear un enlace.
            Revisa el estado del pago antes de volver a cobrar el mismo importe.
          </Text>
        ) : null}
        <ActionButton
          label="Crear enlace para compartir"
          fallback="No pudimos crear el enlace."
          action={async () => {
            await enable({ orderId });
          }}
        />
      </>
    );
  }

  const typedCents = total === undefined ? null : centsFromInput(total);

  return (
    <>
      <Text className="text-sm font-semibold text-foreground">Comparte el cobro</Text>
      <Text className="text-xs leading-5 text-muted">
        Quien abra este enlace puede pagar desde su banco, sin cuenta de Cozi.
      </Text>
      <Button
        onPress={() =>
          void Share.share({
            message: `Te mandé un cobro por Cozi. Págalo desde tu banco: ${url}`,
          }).catch(() => undefined)
        }
      >
        <Button.Label>Compartir enlace</Button.Label>
      </Button>
      <Button
        variant="secondary"
        onPress={() => {
          Clipboard.setString(url);
          toast.show({ variant: "success", label: "Enlace copiado" });
        }}
      >
        <Button.Label>Copiar enlace</Button.Label>
      </Button>
      {fullTotalCents !== null ? (
        <>
          <TextField>
            <Label>Corregir el monto total (MXN)</Label>
            <Input
              accessibilityLabel="Corregir el monto total (MXN)"
              keyboardType="decimal-pad"
              value={total ?? (fullTotalCents / 100).toFixed(2)}
              onChangeText={setTotal}
            />
          </TextField>
          <ActionButton
            label="Guardar monto"
            fallback="No pudimos corregir el monto."
            variant="secondary"
            disabled={typedCents === null || typedCents === fullTotalCents}
            action={async () => {
              if (typedCents === null) {
                return;
              }

              await correctTotal({ orderId, totalCents: typedCents });
              setTotal(undefined);
              toast.show({
                variant: "success",
                label: "Monto actualizado. El enlace sigue siendo el mismo.",
              });
            }}
          />
        </>
      ) : null}
    </>
  );
}
