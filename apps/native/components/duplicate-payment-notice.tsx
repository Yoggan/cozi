import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { useMutation } from "convex/react";
import { Button, Spinner, Text, useToast } from "heroui-native";
import { useState } from "react";
import { Alert, View } from "react-native";
import type { ViewStyle } from "react-native";

import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";

type DuplicatePayment = {
  paymentId: Id<"payments">;
  amountCents: number;
  returnedBy: "seller" | "cozi";
};

/** CoDi depositó dos veces en la cuenta de quien cobra: esa persona lo devuelve y lo confirma. */
export function DuplicatePaymentNotice({
  payments,
  isSeller,
  counterpart,
  style,
}: {
  payments: Array<DuplicatePayment>;
  isSeller: boolean;
  counterpart: string;
  style?: ViewStyle;
}) {
  const markReturned = useMutation(api.orders.markDuplicatePaymentReturned);
  const { toast } = useToast();
  const [pendingId, setPendingId] = useState<Id<"payments"> | null>(null);

  function confirmReturned(payment: DuplicatePayment) {
    Alert.alert(
      "¿Ya lo devolviste?",
      "Confírmalo solo cuando " + counterpart + " ya tenga su dinero de vuelta.",
      [
        { text: "Todavía no", style: "cancel" },
        {
          text: "Ya lo devolví",
          onPress: () => {
            setPendingId(payment.paymentId);
            void markReturned({ paymentId: payment.paymentId })
              .then(() => toast.show({ variant: "success", label: "Marcado como devuelto" }))
              .catch((error: unknown) =>
                toast.show({
                  variant: "danger",
                  label: getErrorMessage(error, "No pudimos marcarlo como devuelto"),
                }),
              )
              .finally(() => setPendingId(null));
          },
        },
      ],
    );
  }

  return payments.map((payment) => (
    <View key={payment.paymentId} className="mt-3 rounded-2xl bg-surface p-4" style={style}>
      <Text className="text-sm font-semibold text-foreground">
        {isSeller ? "Recibiste este pago dos veces" : "Pagaste dos veces"}
      </Text>
      <Text className="mt-1 text-xs leading-5 text-muted tabular-nums">
        {isSeller
          ? "Devuélvele " +
            formatMxn(payment.amountCents) +
            " a " +
            counterpart +
            " con una transferencia desde tu banco. El dinero llegó directo a tu cuenta, así que Cozi no puede devolverlo por ti."
          : payment.returnedBy === "cozi"
            ? "Cozi recibió " + formatMxn(payment.amountCents) + " de más y te lo va a devolver."
            : counterpart +
              " recibió " +
              formatMxn(payment.amountCents) +
              " de más y te lo va a devolver. Escríbele si no te llega."}
      </Text>
      {isSeller ? (
        <Button
          className="mt-3"
          variant="secondary"
          onPress={() => confirmReturned(payment)}
          isDisabled={pendingId !== null}
        >
          {pendingId === payment.paymentId ? (
            <Spinner size="sm" color="default" />
          ) : (
            <Button.Label>Ya lo devolví</Button.Label>
          )}
        </Button>
      ) : null}
    </View>
  ));
}
