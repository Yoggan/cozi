import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  allocateEqual,
  customSplitProblem,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  unassignedCents,
} from "@cozi/backend/convex/lib/requestSplit";
import { useMutation } from "convex/react";
import { Button, Input, Label, Text, TextField } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";

import { ActionButton, ShareList } from "@/components/request-card";
import type { RequestProgress } from "@/components/request-card";
import { formatMxn } from "@/lib/money";
import { centsFromInput } from "../../shared/amount";

export function SplitRequest({
  orderId,
  totalCents,
  split,
  readOnly,
  progress,
}: {
  orderId: Id<"orders">;
  totalCents: number;
  split: boolean;
  readOnly: boolean;
  progress: RequestProgress | null;
}) {
  const configure = useMutation(api.requestSplit.configureEqualSplit);
  const configureCustom = useMutation(api.requestSplit.configureCustomSplit);
  const [mode, setMode] = useState<"equal" | "custom">("equal");
  const [size, setSize] = useState(3);
  const [typed, setTyped] = useState<Array<string>>(["", ""]);
  const [typedTotal, setTypedTotal] = useState<string>();
  const inputTotal = typedTotal ?? (totalCents / 100).toFixed(2);
  const newTotal = centsFromInput(inputTotal);
  const preview = newTotal === null ? null : allocateEqual(newTotal, size);
  const locked = progress?.hasClaim ?? false;

  // An empty or malformed box counts as nothing yet, so the remainder shown is what is still open.
  const custom = typed.map((value) => centsFromInput(value));
  const customAmounts = custom.filter((cents): cents is number => cents !== null);
  const complete = custom.every((cents) => cents !== null);
  const unassigned = unassignedCents(newTotal ?? 0, customAmounts);

  const problem =
    newTotal !== null && complete
      ? customSplitProblem(newTotal, customAmounts)
      : "Escribe cada monto";

  return (
    <>
      <Text className="text-sm font-semibold text-foreground">Dividir el cobro</Text>
      {progress ? (
        <>
          <Text className="text-sm text-foreground">
            {progress.confirmedCount} de {progress.groupSize} partes pagadas ·{" "}
            {formatMxn(progress.confirmedCents)} de {formatMxn(totalCents)}
          </Text>
          <Text className="text-xs leading-5 text-muted">
            Faltan {formatMxn(progress.outstandingCents)}.
            {progress.reservedCount > 0
              ? ` ${progress.reservedCount} ${progress.reservedCount === 1 ? "parte reservada" : "partes reservadas"} por pagar.`
              : ""}
          </Text>
          <ShareList shares={progress.shares} />
        </>
      ) : null}
      {readOnly ? null : locked ? (
        <Text className="text-xs leading-5 text-muted">
          Alguien ya reservó una parte. El total y las partes ya no se pueden cambiar.
        </Text>
      ) : (
        <>
          <View className="flex-row gap-2" accessibilityLabel="Tipo de división">
            {(["equal", "custom"] as const).map((value) => (
              <Button
                key={value}
                className="flex-1"
                size="sm"
                variant={mode === value ? "primary" : "secondary"}
                accessibilityState={{ selected: mode === value }}
                onPress={() => setMode(value)}
              >
                <Button.Label>
                  {value === "equal" ? "Partes iguales" : "Montos exactos"}
                </Button.Label>
              </Button>
            ))}
          </View>
          <TextField>
            <Label>Total del cobro (MXN)</Label>
            <Input
              accessibilityLabel="Total del cobro (MXN)"
              keyboardType="decimal-pad"
              value={inputTotal}
              onChangeText={setTypedTotal}
            />
          </TextField>
          {mode === "equal" ? (
            <>
              <View className="flex-row items-center justify-between">
                <Text className="text-sm text-muted">Personas</Text>
                <View className="flex-row items-center gap-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    accessibilityLabel="Menos personas"
                    isDisabled={size <= MIN_GROUP_SIZE}
                    onPress={() => setSize(size - 1)}
                  >
                    <Button.Label>−</Button.Label>
                  </Button>
                  <Text className="w-6 text-center text-base font-semibold text-foreground">
                    {size}
                  </Text>
                  <Button
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    accessibilityLabel="Más personas"
                    isDisabled={size >= MAX_GROUP_SIZE}
                    onPress={() => setSize(size + 1)}
                  >
                    <Button.Label>+</Button.Label>
                  </Button>
                </View>
              </View>
              {preview ? (
                <View className="gap-1">
                  {preview.map((cents, index) => (
                    <Text key={index} className="text-sm text-foreground">
                      Parte {index + 1}: {formatMxn(cents)}
                    </Text>
                  ))}
                </View>
              ) : (
                <Text className="text-xs text-muted">
                  {newTotal === null
                    ? "Escribe el total con hasta dos decimales."
                    : "Cada parte debe ser de al menos $10 MXN."}
                </Text>
              )}
            </>
          ) : (
            <>
              {typed.map((value, index) => (
                <View key={index} className="flex-row items-end gap-2">
                  <TextField className="flex-1">
                    <Label>Parte {index + 1} (MXN)</Label>
                    <Input
                      accessibilityLabel={`Parte ${index + 1} (MXN)`}
                      keyboardType="decimal-pad"
                      value={value}
                      onChangeText={(text) =>
                        setTyped(typed.map((old, at) => (at === index ? text : old)))
                      }
                    />
                  </TextField>
                  {typed.length > MIN_GROUP_SIZE ? (
                    <Button
                      variant="ghost"
                      accessibilityLabel={`Quitar parte ${index + 1}`}
                      onPress={() => setTyped(typed.filter((_, at) => at !== index))}
                    >
                      <Button.Label>Quitar</Button.Label>
                    </Button>
                  ) : null}
                </View>
              ))}
              {typed.length < MAX_GROUP_SIZE ? (
                <Button variant="ghost" onPress={() => setTyped([...typed, ""])}>
                  <Button.Label>Agregar parte</Button.Label>
                </Button>
              ) : null}
              <Text className="text-xs text-muted">
                {newTotal === null
                  ? "Escribe el total con hasta dos decimales."
                  : unassigned === 0
                    ? (problem ?? "Todo el monto está asignado.")
                    : unassigned > 0
                      ? `Falta asignar ${formatMxn(unassigned)} de ${formatMxn(newTotal)}.`
                      : `Te pasaste por ${formatMxn(-unassigned)}.`}
              </Text>
            </>
          )}
          <ActionButton
            label={split ? "Guardar cambios" : "Dividir y activar el enlace"}
            fallback="No pudimos dividir el cobro."
            disabled={mode === "equal" ? !preview : problem !== null}
            action={async () => {
              if (newTotal === null) {
                return;
              }

              if (mode === "equal") {
                await configure({ orderId, groupSize: size, totalCents: newTotal });
              } else {
                await configureCustom({
                  orderId,
                  amountsCents: customAmounts,
                  totalCents: newTotal,
                });
              }

              setTypedTotal(undefined);
            }}
          />
          <Text className="text-xs leading-5 text-muted">
            Cada quien elige su parte en el enlace. Puedes cambiar el total y las partes hasta que
            alguien reserve una. No pedimos nombres ni teléfonos.
          </Text>
        </>
      )}
    </>
  );
}
