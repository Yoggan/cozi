import { useConversation } from "@cozi/backend/client/use-conversation";
import { api } from "@cozi/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Icon } from "@/components/icon";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Spinner, Text, useThemeColor, useToast } from "heroui-native";
import { Fragment, useEffect, useRef, useState } from "react";
import { Alert, Clipboard, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAppTheme } from "@/contexts/app-theme-context";
import { authClient } from "@/lib/auth-client";
import { formatMxn } from "@/lib/money";
import { firstParam } from "@/lib/search-params";

import { personalPaymentText } from "../../../shared/payment-bubble";

function formatMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ConversationScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ threadId: string }>();
  const threadId = firstParam(params.threadId);
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { isImmersive, baseColor, cardColor, cardBorder } = useAppTheme();
  const background = useThemeColor("background");
  const muted = useThemeColor("muted");
  const success = useThemeColor("success");
  const successForeground = useThemeColor("success-foreground");

  const thread = useConversation(threadId);
  const sendMessage = useMutation(api.messages.sendMessage);
  const markRead = useMutation(api.messages.markRead);
  const setMuted = useMutation(api.messages.setMuted);
  const setCounterpartBlocked = useMutation(api.messages.setCounterpartBlocked);
  const reportThread = useMutation(api.messages.reportThread);
  const { data: session } = authClient.useSession();

  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isSavingMute, setIsSavingMute] = useState(false);
  const [isModerating, setIsModerating] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [following, setFollowing] = useState(true);
  const [hasNewItems, setHasNewItems] = useState(false);
  const newestItem = thread?.timeline.at(-1);
  const newestId = newestItem?.kind === "message" ? newestItem.messageId : newestItem?.publicId;
  const previousNewest = useRef<typeof newestId>(undefined);
  // RN's KeyboardAvoidingView misses the keyboard under KeyboardProvider (edge-to-edge),
  // so reserve the keyboard's height here; this screen's bottom is the window's bottom.
  const keyboard = useReanimatedKeyboardAnimation();

  const keyboardSpacer = useAnimatedStyle(() => ({
    // Trade the home-indicator padding for a 12pt gap while the keyboard is up.
    height: Math.max(0, -keyboard.height.value - insets.bottom + 12 * keyboard.progress.value),
  }));

  const unread = thread?.unreadCount ?? 0;
  const conversationId = thread?.threadId;

  useEffect(() => {
    if (conversationId && following && unread > 0) {
      void markRead({ threadId: conversationId });
    }
  }, [conversationId, following, markRead, unread]);

  useEffect(() => {
    if (!newestId || previousNewest.current === newestId) {
      return;
    }

    if (!following && previousNewest.current) {
      setHasNewItems(true);
    }

    previousNewest.current = newestId;
  }, [following, newestId]);

  function jumpToLatest() {
    setFollowing(true);
    setHasNewItems(false);
    scrollRef.current?.scrollToEnd({ animated: true });
  }

  const cleaned = draft.trim();
  const canSend = thread?.canSend === true && cleaned.length > 0 && !isSending && !isModerating;

  async function moderate(action: () => Promise<null>, fallback: string) {
    setIsModerating(true);

    try {
      await action();
    } catch (error) {
      toast.show({ variant: "danger", label: conversationError(error, fallback) });
    } finally {
      setIsModerating(false);
    }
  }

  async function toggleMute() {
    if (!thread || !session || isSavingMute) {
      return;
    }

    setIsSavingMute(true);

    try {
      await setMuted({
        threadId: thread.threadId,
        muted: !thread.isMuted,
        authUserId: session.user.id,
      });
    } catch {
      toast.show({ variant: "danger", label: "No pudimos actualizar esta conversación" });
    } finally {
      setIsSavingMute(false);
    }
  }

  async function handleSend() {
    if (!thread || !canSend) {
      return;
    }

    setIsSending(true);

    try {
      await sendMessage({ threadId: thread.threadId, text: cleaned });
      setDraft("");
      jumpToLatest();
    } catch (error) {
      toast.show({
        variant: "danger",
        label: conversationError(error, "No pudimos enviar el mensaje"),
      });
    } finally {
      setIsSending(false);
    }
  }

  function copyMessage(text: string) {
    Clipboard.setString(text);
    toast.show({ variant: "success", label: "Mensaje copiado" });
  }

  if (thread === undefined) {
    return (
      <View
        className="flex-1 items-center justify-center bg-background"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Spinner />
      </View>
    );
  }

  if (thread === null) {
    return (
      <View
        className="flex-1 items-center justify-center gap-3 bg-background px-8"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Icon name="chatbubbles-outline" size={32} color={muted} />
        <Text className="text-center text-lg font-semibold text-foreground">
          Conversación no disponible
        </Text>
        <Text className="text-center text-sm text-muted">
          Este hilo no existe o ya no tienes acceso a él.
        </Text>
      </View>
    );
  }

  const current = thread;
  const blockLabel = current.blockedByViewer ? "Desbloquear" : "Bloquear";

  function confirmBlock() {
    const blocked = !current.blockedByViewer;
    Alert.alert(
      blockLabel,
      blocked
        ? "Se desactivará el envío entre ambas cuentas. Podrás seguir leyendo el historial."
        : "Esto quitará tu bloqueo en todas las conversaciones con esta cuenta.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: blockLabel,
          style: blocked ? "destructive" : "default",
          onPress: () =>
            void moderate(
              () => setCounterpartBlocked({ threadId: current.threadId, blocked }),
              "No pudimos cambiar el bloqueo",
            ),
        },
      ],
    );
  }

  function confirmReport() {
    Alert.alert(
      "Reportar conversación",
      "Soporte de Cozi podrá revisar hasta 20 mensajes, incluido el último que recibiste.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Reportar",
          onPress: () =>
            void moderate(
              () => reportThread({ threadId: current.threadId }),
              "No pudimos enviar el reporte",
            ),
        },
      ],
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: isImmersive ? baseColor : background }}>
      <View className="px-5 pb-2 pt-4">
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1">
            <Text className="text-lg font-semibold text-foreground">{current.counterpartName}</Text>
            {current.counterpartHandle ? (
              <Text className="text-sm text-muted">@{current.counterpartHandle}</Text>
            ) : null}
          </View>
          {current.canBlockOrReport || current.business || current.order?.isBusinessOrder ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Opciones de conversación"
              accessibilityState={{ expanded: optionsOpen }}
              className="size-11 items-center justify-center rounded-full bg-surface"
              onPress={() => setOptionsOpen(!optionsOpen)}
            >
              <Icon name="settings-outline" size={22} color={muted} />
            </Pressable>
          ) : null}
        </View>
        {!current.order && current.business ? (
          <Text className="mt-1 text-xs text-muted">{current.business.name}</Text>
        ) : null}
        {optionsOpen ? (
          <View className="flex-row flex-wrap items-center gap-x-4">
            {current.business || current.order?.isBusinessOrder ? (
              <Pressable
                accessibilityRole="button"
                disabled={isSavingMute}
                className="min-h-12 justify-center"
                onPress={() => void toggleMute()}
              >
                <Text className="text-sm font-medium text-foreground">
                  {current.isMuted ? "Quitar silencio" : "Silenciar"}
                </Text>
              </Pressable>
            ) : null}
            {current.canBlockOrReport ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={isModerating}
                  onPress={confirmBlock}
                  className="min-h-12 justify-center"
                >
                  <Text className="text-sm font-medium text-foreground">{blockLabel}</Text>
                </Pressable>
                {current.reportStatus !== "available" ? (
                  <Text accessibilityLiveRegion="polite" className="text-sm text-muted">
                    {
                      {
                        pending: "Reporte enviado",
                        reviewed: "Reporte revisado",
                        syncing: "Actualizando reportes…",
                      }[current.reportStatus]
                    }
                  </Text>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    disabled={isModerating}
                    onPress={confirmReport}
                    className="min-h-12 justify-center"
                  >
                    <Text className="text-sm font-medium text-foreground">
                      Reportar conversación
                    </Text>
                  </Pressable>
                )}
              </>
            ) : null}
          </View>
        ) : null}
      </View>

      <ScrollView
        ref={scrollRef}
        className="flex-1"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "flex-end",
          gap: 10,
          paddingHorizontal: 20,
          paddingVertical: 12,
        }}
        onLayout={() => {
          if (following) {
            scrollRef.current?.scrollToEnd({ animated: false });
          }
        }}
        onContentSizeChange={() => {
          if (following) {
            scrollRef.current?.scrollToEnd({ animated: false });
          }
        }}
        onScroll={({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }) => {
          const atBottom = contentSize.height - contentOffset.y - layoutMeasurement.height < 72;
          setFollowing(atBottom);

          if (atBottom) {
            setHasNewItems(false);
          }
        }}
        maintainVisibleContentPosition={following ? undefined : { minIndexForVisible: 0 }}
        scrollEventThrottle={32}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      >
        {current.timeline.length === 0 ? (
          <Text className="py-8 text-center text-sm text-muted">Aún no hay mensajes.</Text>
        ) : (
          current.timeline.map((message, index) => (
            <Fragment key={message.kind === "transaction" ? message.publicId : message.messageId}>
              {new Date(current.timeline[index - 1]?.createdAt ?? Number.NaN).toDateString() !==
              new Date(message.createdAt).toDateString() ? (
                <Text className="self-center py-1 text-xs font-medium text-muted">
                  {new Date(message.createdAt).toLocaleDateString("es-MX", { dateStyle: "medium" })}
                </Text>
              ) : null}
              {message.kind === "transaction" ? (
                <PaymentBubble
                  order={{ ...message, kind: message.orderKind }}
                  onPress={() =>
                    router.push({
                      pathname: "/order/[publicId]",
                      params: { publicId: message.publicId },
                    })
                  }
                />
              ) : (
                <View
                  key={message.messageId}
                  className={message.isMine ? "items-end" : "items-start"}
                >
                  <Pressable
                    accessibilityActions={[{ name: "copy", label: "Copiar mensaje" }]}
                    onAccessibilityAction={({ nativeEvent }) => {
                      if (nativeEvent.actionName === "copy") {
                        copyMessage(message.text);
                      }
                    }}
                    onLongPress={() => copyMessage(message.text)}
                    className={`max-w-[82%] rounded-2xl px-4 py-2.5 ${
                      message.isMine ? "bg-success" : "bg-surface"
                    }`}
                    style={
                      !message.isMine && isImmersive
                        ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
                        : undefined
                    }
                  >
                    <Text
                      className={`text-sm ${
                        message.isMine ? "text-success-foreground" : "text-foreground"
                      }`}
                    >
                      {message.text}
                    </Text>
                  </Pressable>
                  <Text className="mt-1 px-1 text-xs text-muted">
                    {formatMessageTime(message.createdAt)}
                  </Text>
                </View>
              )}
            </Fragment>
          ))
        )}
      </ScrollView>

      {hasNewItems ? (
        <Pressable
          accessibilityRole="button"
          onPress={jumpToLatest}
          className="min-h-12 self-center justify-center px-4"
        >
          <Text className="text-sm font-semibold text-foreground">Ver lo nuevo</Text>
        </Pressable>
      ) : null}

      {current.canSend ? (
        <View
          className="flex-row items-end gap-2 px-4 pt-2"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          <TextInput
            accessibilityLabel="Mensaje"
            accessibilityHint="Escribe hasta 1,000 caracteres."
            value={draft}
            onChangeText={setDraft}
            placeholder="Escribe un mensaje"
            placeholderTextColor={muted}
            selectionColor={success}
            cursorColor={success}
            underlineColorAndroid="transparent"
            multiline
            maxLength={1000}
            className="min-h-12 flex-1 rounded-3xl bg-surface px-4 py-3 text-base text-foreground"
            style={{ maxHeight: 112, color: isImmersive ? "#FFFFFF" : undefined }}
          />
          <Pressable
            accessibilityLabel={isSending ? "Enviando mensaje…" : "Enviar mensaje"}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend, busy: isSending }}
            disabled={!canSend}
            onPress={handleSend}
            className={`h-12 w-12 items-center justify-center rounded-full ${
              canSend ? "bg-success" : "bg-surface-secondary"
            }`}
          >
            {isSending ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Icon name="send" size={18} color={canSend ? successForeground : muted} />
            )}
          </Pressable>
        </View>
      ) : (
        <Text
          accessibilityLiveRegion="polite"
          className="border-t border-border px-4 pt-3 text-sm text-muted"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          No se pueden enviar mensajes en esta conversación.
        </Text>
      )}
      <Animated.View style={keyboardSpacer} />
    </View>
  );
}

type ThreadOrder = NonNullable<
  NonNullable<FunctionReturnType<typeof api.messages.getThread>>["order"]
>;

/** The thread's payment as a chat bubble, on the side of whoever started it. */
function PaymentBubble({ order, onPress }: { order: ThreadOrder; onPress: () => void }) {
  const { isImmersive, cardColor, cardBorder } = useAppTheme();
  const muted = useThemeColor("muted");
  const success = useThemeColor("success");
  const foreground = useThemeColor("foreground");
  const isPaid = order.status === "paid" || order.status === "fulfilled";
  const { title, status: statusLabel, received } = personalPaymentText(order);

  return (
    <View className={order.fromViewer ? "items-end" : "items-start"}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title} de ${formatMxn(order.amountCents)}, ${order.concept}, ${statusLabel}. Ver detalle`}
        onPress={onPress}
        className="w-[68%] gap-4 rounded-3xl bg-surface-secondary px-5 py-4"
        style={
          isImmersive
            ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
            : undefined
        }
      >
        <View className="flex-row items-center gap-1.5">
          <Icon name={order.kind === "send" ? "send" : "receipt"} size={14} color={muted} />
          <Text className="flex-1 text-xs font-semibold text-muted">{title}</Text>
          <Icon name="chevron-forward" size={14} color={muted} />
        </View>
        <Text
          className="text-center text-4xl font-bold"
          style={{
            color: received ? success : foreground,
            fontVariant: ["tabular-nums"],
            letterSpacing: -1,
          }}
          adjustsFontSizeToFit
          numberOfLines={1}
        >
          {formatMxn(order.amountCents)}
        </Text>
        <View className="items-center gap-0.5">
          <Text className="text-sm text-foreground" numberOfLines={1}>
            {order.concept}
          </Text>
          <View className="flex-row items-center gap-1">
            {isPaid ? (
              <Icon name="checkmark-circle" size={12} color={received ? success : muted} />
            ) : null}
            <Text className="text-xs text-muted">{statusLabel}</Text>
          </View>
        </View>
      </Pressable>
      <Text className="mt-1 px-1 text-[10px] text-muted">{formatMessageTime(order.createdAt)}</Text>
    </View>
  );
}

function conversationError(error: unknown, fallback: string) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}
