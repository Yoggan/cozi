import { FilterPill } from "@/components/filter-pill";
import { tabBarClearance } from "@/components/glass-tab-bar";
import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { Text, useThemeColor } from "heroui-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Container } from "@/components/container";
import { useAppTheme } from "@/contexts/app-theme-context";
import { conversationPreview, unreadLabel } from "../../../shared/conversation";
import { formatMxn } from "@/lib/money";

const FILTERS = [
  { label: "Todas", unread: false },
  { label: "No leídas", unread: true },
];

const IMMERSIVE_DIVIDER = { borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)" };

function formatThreadDate(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();

  const isToday =
    date.getDate() === today.getDate() &&
    date.getMonth() === today.getMonth() &&
    date.getFullYear() === today.getFullYear();

  return isToday
    ? date.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

export default function MessagesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const threads = useQuery(api.messages.listThreads, { limit: 50 });
  const [unreadOnly, setUnreadOnly] = useState(false);
  const recentThreads = threads ?? [];

  const visibleThreads = unreadOnly
    ? recentThreads.filter((thread) => thread.unreadCount > 0)
    : recentThreads;

  const foreground = useThemeColor("foreground");
  const { isImmersive, cardColor, cardBorder } = useAppTheme();

  return (
    <Container
      className="px-4"
      style={{ paddingTop: insets.top, paddingBottom: tabBarClearance(insets.bottom) }}
    >
      <View className="pb-4 pt-4">
        <Text
          accessibilityRole="header"
          className="text-2xl font-semibold tracking-tight text-foreground"
          style={isImmersive ? { color: "#FFFFFF" } : undefined}
        >
          Mensajes
        </Text>
        <Text
          className="mt-1 text-sm text-muted"
          style={isImmersive ? { color: "rgba(255,255,255,0.72)" } : undefined}
        >
          Conversaciones de tus pagos y negocios.
        </Text>
      </View>

      {threads && threads.length > 0 ? (
        <View className="mb-4 flex-row gap-2">
          {FILTERS.map(({ label, unread }) => (
            <FilterPill
              key={label}
              label={label}
              selected={unreadOnly === unread}
              accessibilityLabel={`${label}, conversaciones recientes`}
              onPress={() => setUnreadOnly(unread)}
            />
          ))}
        </View>
      ) : null}

      <View
        className={isImmersive ? "rounded-2xl px-4" : "rounded-2xl bg-surface px-4"}
        style={
          isImmersive
            ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
            : undefined
        }
      >
        {threads === undefined ? (
          <View className="py-10">
            <Text
              accessibilityRole="progressbar"
              accessibilityState={{ busy: true }}
              className="text-center text-sm text-muted"
            >
              Cargando conversaciones…
            </Text>
          </View>
        ) : threads.length === 0 ? (
          <View className="items-center py-14">
            <View className="h-14 w-14 items-center justify-center rounded-full bg-surface-secondary">
              <Icon name="chatbubbles-outline" size={24} color={foreground} />
            </View>
            <Text className="mt-4 text-base font-medium text-foreground">Aún no hay mensajes</Text>
            <Text className="mt-1 max-w-[240px] text-center text-sm text-muted">
              Abre una conversación desde el detalle de un pago.
            </Text>
          </View>
        ) : visibleThreads.length === 0 ? (
          <View className="py-10">
            <Text
              accessibilityLiveRegion="polite"
              className="text-center text-sm text-muted"
              style={isImmersive ? { color: "rgba(255,255,255,0.72)" } : undefined}
            >
              No tienes conversaciones recientes sin leer.
            </Text>
          </View>
        ) : (
          visibleThreads.map((thread, index) => {
            const context = thread.order?.isBusinessOrder
              ? `${thread.order.concept} · ${formatMxn(thread.order.amountCents)}`
              : null;

            const handle = thread.counterpartHandle ? `@${thread.counterpartHandle}` : null;
            const detail = [handle, context].filter(Boolean).join(" · ");
            const preview = conversationPreview(thread);
            const date = formatThreadDate(thread.lastMessageAt);
            const unread = thread.unreadCount > 0 ? unreadLabel(thread.unreadCount) : null;

            return (
              <Animated.View
                key={thread.threadId}
                entering={FadeInDown.duration(280).delay(Math.min(index * 40, 240))}
                className={!isImmersive && index > 0 ? "border-t border-border" : undefined}
                style={isImmersive && index > 0 ? IMMERSIVE_DIVIDER : undefined}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={[thread.counterpartName, detail, unread, preview, date]
                    .filter(Boolean)
                    .join(", ")}
                  onPress={() =>
                    router.push({
                      pathname: "/messages/[threadId]",
                      params: { threadId: thread.threadId },
                    })
                  }
                  className="flex-row items-center gap-3 py-3"
                >
                  <View className="h-10 w-10 items-center justify-center rounded-full bg-surface-secondary">
                    <Icon
                      name={thread.viewerRole === "owner" ? "storefront-outline" : "person-outline"}
                      size={18}
                      color={foreground}
                    />
                  </View>

                  <View className="flex-1">
                    <View className="flex-row items-center gap-2">
                      <Text
                        className="flex-1 text-sm font-medium text-foreground"
                        numberOfLines={1}
                      >
                        {thread.counterpartName}
                      </Text>
                      <Text className="text-xs text-muted">{date}</Text>
                    </View>
                    {detail ? (
                      <Text
                        className="mt-0.5 text-[13px] text-muted tabular-nums"
                        numberOfLines={2}
                      >
                        {detail}
                      </Text>
                    ) : null}
                    <Text
                      className={`mt-0.5 text-sm ${
                        thread.unreadCount > 0 ? "font-semibold text-foreground" : "text-muted"
                      }`}
                      numberOfLines={1}
                    >
                      {preview}
                    </Text>
                  </View>

                  {thread.unreadCount > 0 ? (
                    <View
                      className="h-5 items-center justify-center rounded-full bg-accent px-1.5"
                      style={{ minWidth: 20 }}
                    >
                      <Text className="text-xs font-bold text-accent-foreground tabular-nums">
                        {thread.unreadCount > 9 ? "9+" : thread.unreadCount}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              </Animated.View>
            );
          })
        )}
      </View>
    </Container>
  );
}
