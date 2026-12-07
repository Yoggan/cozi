import { api } from "@cozi/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import { useLocalSearchParams } from "expo-router";
import { openBrowserAsync } from "expo-web-browser";
import { Button, Spinner, Text, useToast } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";

import { cobroUrl } from "@/lib/cobro-links";
import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";
import { firstParam } from "@/lib/search-params";

export default function SharedRequestScreen() {
  const { toast } = useToast();
  const params = useLocalSearchParams<{ publicId: string }>();
  const publicId = firstParam(params.publicId);
  const [displayNow] = useState(Date.now);

  const checkout = useQuery(
    api.guestCheckout.getCheckout,
    publicId ? { publicId, displayNow } : "skip",
  );

  if (publicId && checkout === undefined) {
    return <Spinner className="m-auto" />;
  }

  if (!checkout) {
    return <Text className="m-6">Este cobro no está disponible.</Text>;
  }

  return (
    <View className="gap-4 p-6">
      <Text className="text-xl font-semibold">{checkout.requester.name} te cobra por Cozi</Text>
      <Text>Total del cobro {formatMxn(checkout.totalCents)}</Text>
      <Text>Falta por pagar {formatMxn(checkout.outstandingCents)}</Text>
      <Button
        onPress={() => {
          void openBrowserAsync(cobroUrl(checkout.publicId)).catch((error: unknown) =>
            toast.show({
              variant: "danger",
              label: getErrorMessage(error, "No pudimos abrir el cobro"),
            }),
          );
        }}
      >
        <Button.Label>Continuar al cobro</Button.Label>
      </Button>
    </View>
  );
}
