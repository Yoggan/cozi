import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  allocateEqual,
  customSplitProblem,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  unassignedCents,
} from "@cozi/backend/convex/lib/requestSplit";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRouter } from "expo-router";
import {
  Button,
  Input,
  Label,
  Spinner,
  Text,
  TextField,
  useThemeColor,
  useToast,
} from "heroui-native";
import { useState } from "react";
import { Alert, Clipboard, Pressable, Share, View } from "react-native";
import type { ViewStyle } from "react-native";

import { Icon } from "@/components/icon";
import { cobroUrl } from "@/lib/cobro-links";
import { getErrorMessage } from "@/lib/errors";
import { formatMxn } from "@/lib/money";

import { centsFromInput } from "../../shared/amount";

type Order = NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;

type Progress = NonNullable<FunctionReturnType<typeof api.requestSplit.getRequesterProgress>>;

const shareLabels = {
  available: "Disponible",
  reserved: "Reservada",
  confirming: "Confirmando pago",
  paid: "Pagada",
  closed: "Sin cobrar",
} as const;

/**
 * Requester tools for a Cobrar Request with no assigned payer, matching the web order page:
 * share the guest link, split it into shares, and stop collecting / replace it.
 */
export function RequestSharing({ order, cardStyle }: { order: Order; cardStyle?: ViewStyle }) {
  const incoming = order.direction === "in";
  const isParent = order.splitRole === "parent";
  const [displayNow] = useState(Date.now);

  const progress = useQuery(
    api.requestSplit.getRequesterProgress,
    isParent && incoming ? { orderId: order.orderId, displayNow } : "skip",
  );

  const setup =
    order.p2pKind === "request" &&
    incoming &&
    !order.customer.handle &&
    (order.status === "draft" || order.status === "awaiting_payment");

  return (
    <>
      {setup && !order.isBillSplitRequest ? (
        <Card style={cardStyle}>
          <ShareRequest
            orderId={order.orderId}
            publicId={order.publicId}
            enabled={order.publicCheckout}
            fullTotalCents={order.splitRole ? null : order.totalCents}
          />
        </Card>
      ) : null}
      {setup && order.splitRole !== "share" && !progress?.closure ? (
        <Card style={cardStyle}>
          <SplitRequest
            orderId={order.orderId}
            totalCents={order.totalCents}
            split={isParent}
            readOnly={order.isBillSplitRequest}
            progress={progress ?? null}
          />
        </Card>
      ) : null}
      {progress ? (
        <RequestClosure orderId={order.orderId} progress={progress} cardStyle={cardStyle} />
      ) : null}
    </>
  );
}

function Card({ style, children }: { style?: ViewStyle; children: React.ReactNode }) {
  return (
    <View className="mt-3 gap-3 rounded-2xl bg-surface p-4" style={style}>
      {children}
    </View>
  );
}

function useRun() {
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function run(key: string, fallback: string, task: () => Promise<void>) {
    setBusy(key);

    try {
      await task();
    } catch (error) {
      toast.show({ variant: "danger", label: getErrorMessage(error, fallback) });
    } finally {
      setBusy(null);
    }
  }

  return { busy, run, toast };
}

function ActionButton({
  label,
  busy,
  disabled,
  variant,
  onPress,
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  onPress: () => void;
}) {
  return (
    <Button variant={variant} onPress={onPress} isDisabled={busy || disabled}>
      {busy ? <Spinner size="sm" color="default" /> : <Button.Label>{label}</Button.Label>}
    </Button>
  );
}

function ShareRequest({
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
  const { busy, run, toast } = useRun();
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
          className="flex-row items-center justify-between"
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
          </Text>
        ) : null}
        <ActionButton
          label="Crear enlace para compartir"
          busy={busy === "enable"}
          onPress={() =>
            void run("enable", "No pudimos crear el enlace.", async () => {
              await enable({ orderId });
            })
          }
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
      <ActionButton
        label="Compartir enlace"
        busy={false}
        onPress={() =>
          void Share.share({
            message: `Te mandé un cobro por Cozi. Págalo desde tu banco: ${url}`,
          }).catch(() => undefined)
        }
      />
      <ActionButton
        label="Copiar enlace"
        variant="secondary"
        busy={false}
        onPress={() => {
          Clipboard.setString(url);
          toast.show({ variant: "success", label: "Enlace copiado" });
        }}
      />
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
            variant="secondary"
            busy={busy === "total"}
            disabled={typedCents === null || typedCents === fullTotalCents}
            onPress={() =>
              void run("total", "No pudimos corregir el monto.", async () => {
                if (typedCents === null) {
                  return;
                }

                await correctTotal({ orderId, totalCents: typedCents });
                setTotal(undefined);
                toast.show({
                  variant: "success",
                  label: "Monto actualizado. El enlace sigue siendo el mismo.",
                });
              })
            }
          />
        </>
      ) : null}
    </>
  );
}

function ShareList({ shares }: { shares: Progress["shares"] }) {
  return (
    <View className="gap-2">
      {shares.map((share, index) => (
        <View key={index} className="flex-row justify-between">
          <Text className="text-sm font-medium text-foreground">
            {formatMxn(share.amountCents)}
          </Text>
          <Text className="text-sm text-muted">{shareLabels[share.status]}</Text>
        </View>
      ))}
    </View>
  );
}

function SplitRequest({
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
  progress: Progress | null;
}) {
  const configure = useMutation(api.requestSplit.configureEqualSplit);
  const configureCustom = useMutation(api.requestSplit.configureCustomSplit);
  const { busy, run } = useRun();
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

  const submitLabel = split ? "Guardar cambios" : "Dividir y activar el enlace";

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
              <ActionButton
                label={submitLabel}
                busy={busy === "equal"}
                disabled={!preview}
                onPress={() =>
                  void run("equal", "No pudimos dividir el cobro.", async () => {
                    if (newTotal === null) {
                      return;
                    }

                    await configure({ orderId, groupSize: size, totalCents: newTotal });
                    setTypedTotal(undefined);
                  })
                }
              />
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
              <ActionButton
                label={submitLabel}
                busy={busy === "custom"}
                disabled={problem !== null}
                onPress={() =>
                  void run("custom", "No pudimos dividir el cobro.", async () => {
                    if (newTotal === null) {
                      return;
                    }

                    await configureCustom({
                      orderId,
                      amountsCents: customAmounts,
                      totalCents: newTotal,
                    });
                    setTypedTotal(undefined);
                  })
                }
              />
            </>
          )}
          <Text className="text-xs leading-5 text-muted">
            Cada quien elige su parte en el enlace. Puedes cambiar el total y las partes hasta que
            alguien reserve una. No pedimos nombres ni teléfonos.
          </Text>
        </>
      )}
    </>
  );
}

/** Stop collecting a split Request, see it close, and start a corrected one for what is left. */
function RequestClosure({
  orderId,
  progress,
  cardStyle,
}: {
  orderId: Id<"orders">;
  progress: Progress;
  cardStyle?: ViewStyle;
}) {
  const router = useRouter();
  const stop = useMutation(api.requestClosure.stopCollecting);
  const replace = useMutation(api.requestClosure.createReplacement);
  const refreshPayment = useAction(api.pey.actions.refreshPayment);
  const { busy, run } = useRun();
  const { closure, confirmedCount, groupSize, confirmedCents } = progress;

  if (!closure) {
    // Nothing to stop once every share is paid.
    if (confirmedCount >= groupSize) {
      return null;
    }

    return (
      <Card style={cardStyle}>
        <Text className="text-sm font-semibold text-foreground">Dejar de cobrar</Text>
        <Text className="text-xs leading-5 text-muted">
          Ya no se aceptarán nuevas partes ni pagos nuevos. Lo que ya se pagó se conserva. Si
          alguien ya está pagando, esperamos su confirmación antes de cerrar el cobro.
        </Text>
        <ActionButton
          label="Dejar de cobrar"
          variant="danger"
          busy={busy === "stop"}
          onPress={() =>
            Alert.alert("Dejar de cobrar", "Ya no se aceptarán nuevas partes ni pagos nuevos.", [
              { text: "Volver", style: "cancel" },
              {
                text: "Dejar de cobrar",
                style: "destructive",
                onPress: () =>
                  void run("stop", "No pudimos dejar de cobrar. Intenta de nuevo.", async () => {
                    await stop({ orderId });
                  }),
              },
            ])
          }
        />
      </Card>
    );
  }

  const closed = closure.state === "closed";
  const pending = closure.pendingPaymentIds.length;

  return (
    <Card style={cardStyle}>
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
          {closure.replacementPublicId ? (
            <ActionButton
              label="Ver el cobro nuevo"
              variant="secondary"
              busy={false}
              onPress={() =>
                router.push({
                  pathname: "/order/[publicId]",
                  params: { publicId: closure.replacementPublicId ?? "" },
                })
              }
            />
          ) : closure.remainingCents !== null && closure.remainingCents > 0 ? (
            <ActionButton
              label={`Crear cobro nuevo por ${formatMxn(closure.remainingCents)}`}
              variant="secondary"
              busy={busy === "replace"}
              onPress={() =>
                void run(
                  "replace",
                  "No pudimos crear el cobro nuevo. Intenta de nuevo.",
                  async () => {
                    const created = await replace({ orderId });

                    router.push({
                      pathname: "/order/[publicId]",
                      params: { publicId: created.publicId },
                    });
                  },
                )
              }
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
            variant="secondary"
            busy={busy === "refresh"}
            onPress={() =>
              void run("refresh", "No pudimos revisar los pagos. Intenta de nuevo.", async () => {
                // Asks Pey about each payment still being confirmed; settlement closes the Request.
                for (const paymentId of closure.pendingPaymentIds) {
                  await refreshPayment({ paymentId });
                }
              })
            }
          />
        </>
      )}
    </Card>
  );
}
