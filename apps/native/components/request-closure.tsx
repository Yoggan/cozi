import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { useAction, useMutation } from "convex/react";
import { useRouter } from "expo-router";
import { Button, Text } from "heroui-native";
import { Alert } from "react-native";
import type { ViewStyle } from "react-native";

import { ActionButton, RequestCard, ShareList } from "@/components/request-card";
import type { RequestProgress } from "@/components/request-card";
import { formatMxn } from "@/lib/money";

function confirmStop() {
  return new Promise<boolean>((resolve) => {
    Alert.alert("Dejar de cobrar", "Ya no se aceptarán nuevas partes ni pagos nuevos.", [
      { text: "Volver", style: "cancel", onPress: () => resolve(false) },
      { text: "Dejar de cobrar", style: "destructive", onPress: () => resolve(true) },
    ]);
  });
}

/** Stop collecting a split Request, see it close, and start a corrected one for what is left. */
export function RequestClosure({
  orderId,
  progress,
  cardStyle,
}: {
  orderId: Id<"orders">;
  progress: RequestProgress;
  cardStyle?: ViewStyle;
}) {
  const router = useRouter();
  const stop = useMutation(api.requestClosure.stopCollecting);
  const replace = useMutation(api.requestClosure.createReplacement);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);

  const openRequest = (publicId: string) =>
    router.push({ pathname: "/order/[publicId]", params: { publicId } });

  const { closure, confirmedCount, groupSize, confirmedCents } = progress;

  if (!closure) {
    // Nothing to stop once every share is paid.
    if (confirmedCount >= groupSize) {
      return null;
    }

    return (
      <RequestCard style={cardStyle}>
        <Text className="text-sm font-semibold text-foreground">Dejar de cobrar</Text>
        <Text className="text-xs leading-5 text-muted">
          Ya no se aceptarán nuevas partes ni pagos nuevos. Lo que ya se pagó se conserva. Si
          alguien ya está pagando, esperamos su confirmación antes de cerrar el cobro.
        </Text>
        <ActionButton
          label="Dejar de cobrar"
          fallback="No pudimos dejar de cobrar. Intenta de nuevo."
          variant="danger"
          action={async () => {
            if (await confirmStop()) {
              await stop({ orderId });
            }
          }}
        />
      </RequestCard>
    );
  }

  const closed = closure.state === "closed";
  const pending = closure.pendingPaymentIds.length;
  const { replacementPublicId } = closure;

  return (
    <RequestCard style={cardStyle}>
      <Text accessibilityRole="header" className="text-sm font-semibold text-foreground">
        {closed ? "Cobro cerrado" : "Cerrando el cobro"}
      </Text>
      <Text className="text-sm text-foreground">
        {confirmedCount} de {groupSize} partes pagadas · {formatMxn(confirmedCents)} de{" "}
        {formatMxn(confirmedCents + progress.outstandingCents)}
      </Text>
      <ShareList shares={progress.shares} />
      {closed ? (
        <>
          <Text className="text-xs leading-5 text-muted">
            Dejaste de cobrar. Los pagos confirmados y su historial se conservan en este cobro, y su
            enlace queda cerrado.
          </Text>
          {replacementPublicId ? (
            <Button variant="secondary" onPress={() => openRequest(replacementPublicId)}>
              <Button.Label>Ver el cobro nuevo</Button.Label>
            </Button>
          ) : closure.remainingCents !== null && closure.remainingCents > 0 ? (
            <ActionButton
              label={`Crear cobro nuevo por ${formatMxn(closure.remainingCents)}`}
              fallback="No pudimos crear el cobro nuevo. Intenta de nuevo."
              variant="secondary"
              action={async () => openRequest((await replace({ orderId })).publicId)}
            />
          ) : null}
        </>
      ) : (
        <>
          <Text className="text-xs leading-5 text-muted">
            Ya no se aceptan nuevas partes. Estamos confirmando{" "}
            {pending === 1
              ? "1 pago que ya estaba en proceso"
              : `${pending} pagos que ya estaban en proceso`}
            . Si se confirman cuentan en el total. Cuando ninguno pueda pagarse cerramos el cobro y
            podrás crear uno nuevo por lo que falte; no cerramos por tiempo.
          </Text>
          <ActionButton
            label="Revisar pagos pendientes"
            fallback="No pudimos revisar los pagos. Intenta de nuevo."
            variant="secondary"
            // Asks Pey about each payment still being confirmed; settlement closes the Request.
            action={async () => {
              await Promise.all(
                closure.pendingPaymentIds.map((paymentId) => refreshPayment({ paymentId })),
              );
            }}
          />
        </>
      )}
    </RequestCard>
  );
}
