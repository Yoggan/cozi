import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { reimbursementAllocation } from "@cozi/backend/convex/lib/equalShares";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { useToast } from "heroui-native";
import { useState } from "react";
import { Share, Text, View } from "react-native";

import { GlassField, PrimaryPillButton, usePaymentTheme } from "@/components/payment-controls";
import { cobroUrl } from "@/lib/cobro-links";
import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";

export function SharedBillSplit({
  orderId,
  totalCents,
  split,
  hasReceivingAccount,
  guestPaymentsAvailable,
}: {
  orderId: Id<"orders">;
  totalCents: number;
  split: NonNullable<FunctionReturnType<typeof api.splits.getSharedForOrder>>["split"];
  hasReceivingAccount: boolean;
  guestPaymentsAvailable: boolean;
}) {
  const { toast } = useToast();
  const theme = usePaymentTheme();
  const create = useMutation(api.splits.createSharedForOrder);
  const [count, setCount] = useState("3");
  const [creating, setCreating] = useState(false);
  const allocation = reimbursementAllocation(totalCents, Number(count));

  async function share(publicId: string) {
    try {
      await Share.share({ message: `Paga tu parte de la cuenta en Cozi: ${cobroUrl(publicId)}` });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos compartir el enlace"),
      });
    }
  }

  if (split) {
    return (
      <View style={{ gap: 12 }}>
        <Text style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>
          División con enlace
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: 14 }}>
          {split.confirmedCount} de {split.guestCount} partes pagadas ·{" "}
          {formatMxn(split.confirmedCents)} de {formatMxn(split.requestedCents)}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: 14 }}>
          Tu parte: {formatMxn(split.payerShareCents)}
        </Text>
        {!split.canShare ? (
          <Text style={{ color: theme.textMuted, fontSize: 14 }}>
            Este enlace ya no acepta pagos.
          </Text>
        ) : guestPaymentsAvailable ? (
          <PrimaryPillButton
            isDisabled={false}
            isSubmitting={false}
            label="Compartir enlace"
            onPress={() => void share(split.publicId)}
          />
        ) : (
          <Text style={{ color: theme.textMuted, fontSize: 14 }}>
            Los pagos por enlace están pendientes de la verificación de celular.
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={{ gap: 14 }}>
      <GlassField
        icon="people-outline"
        label="¿Cuántas personas, incluyéndote?"
        keyboardType="number-pad"
        onChangeText={setCount}
        value={count}
      />
      <Text style={{ color: theme.textMuted, fontSize: 14 }}>
        {allocation
          ? `Tu parte: ${formatMxn(allocation.payerShareCents)}. Cada invitado paga ${formatMxn(allocation.guestShareCents)}. A cobrar: ${formatMxn(allocation.requestedCents)}.`
          : "Elige entre 2 y 12 personas, con al menos $10 MXN por parte."}
      </Text>
      {!guestPaymentsAvailable ? (
        <Text style={{ color: theme.textMuted, fontSize: 14 }}>
          Los pagos por enlace están pendientes de la verificación de celular.
        </Text>
      ) : null}
      <PrimaryPillButton
        isDisabled={!allocation || !hasReceivingAccount || !guestPaymentsAvailable}
        isSubmitting={creating}
        label="Crear enlace"
        onPress={async () => {
          setCreating(true);

          try {
            await create({ sourceOrderId: orderId, groupSize: Number(count) });
          } catch (error) {
            toast.show({
              variant: "danger",
              label: getErrorMessage(error, "No pudimos crear el enlace"),
            });
          } finally {
            setCreating(false);
          }
        }}
      />
    </View>
  );
}
