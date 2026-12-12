import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useQuery } from "convex/react";
import { Tabs } from "expo-router/js-tabs";
import { Text, useThemeColor } from "heroui-native";
import { View } from "react-native";
import type { ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { messagesTabLabel } from "../../../shared/conversation";
import { GlassTabBar } from "@/components/glass-tab-bar";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";

function MessagesTabIcon({
  color,
  size,
  focused,
  unreadCount,
}: {
  unreadCount: number;
  color: ColorValue;
  size: number;
  focused: boolean;
}) {
  const badge = useThemeColor("accent");
  const badgeText = useThemeColor("accent-foreground");

  return (
    <View>
      <Icon name={focused ? "chatbubbles" : "chatbubbles-outline"} size={size} color={color} />
      {unreadCount > 0 ? (
        <View
          style={{
            position: "absolute",
            top: -5,
            right: -9,
            minWidth: 18,
            minHeight: 18,
            borderRadius: 9,
            paddingHorizontal: 3,
            backgroundColor: badge,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            style={{
              color: badgeText,
              fontSize: 11,
              fontWeight: "700",
              fontVariant: ["tabular-nums"],
            }}
          >
            {unreadCount > 9 ? "9+" : unreadCount}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function AppTabs() {
  const profile = useProfile();
  const unreadCount = useQuery(api.messages.unreadTotal) ?? 0;
  const isBusiness = profile.accountType === "business";
  const { isImmersive, baseColor } = useAppTheme();
  const background = useThemeColor("background");
  const { top } = useSafeAreaInsets();
  const backgroundColor = isImmersive ? baseColor : background;
  // The standalone orders and catalog routes get this inset from the stack header.
  const businessScene = { paddingTop: top, backgroundColor };

  return (
    <View style={{ flex: 1, backgroundColor }}>
      <Tabs tabBar={(props) => <GlassTabBar {...props} />} screenOptions={{ headerShown: false }}>
        <Tabs.Screen
          name="index"
          options={{
            title: isBusiness ? "Negocio" : "Inicio",
            tabBarIcon: ({ color, size, focused }) =>
              isBusiness ? (
                <Icon
                  name={focused ? "storefront" : "storefront-outline"}
                  size={size}
                  color={color}
                />
              ) : (
                <Icon name={focused ? "wallet" : "wallet-outline"} size={size} color={color} />
              ),
          }}
        />
        <Tabs.Screen
          name="orders"
          options={{
            href: isBusiness ? undefined : null,
            sceneStyle: businessScene,
            title: "Pedidos",
            tabBarIcon: ({ color, size, focused }) => (
              <Icon name={focused ? "receipt" : "receipt-outline"} size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="catalog"
          options={{
            href: isBusiness ? undefined : null,
            sceneStyle: businessScene,
            title: "Catálogo",
            tabBarIcon: ({ color, size, focused }) => (
              <Icon name={focused ? "pricetags" : "pricetags-outline"} size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="activity"
          options={{
            href: isBusiness ? null : undefined,
            title: "Actividad",
            tabBarIcon: ({ color, size, focused }) => (
              <Icon name={focused ? "receipt" : "receipt-outline"} size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="messages"
          options={{
            title: "Mensajes",
            tabBarAccessibilityLabel: messagesTabLabel(unreadCount),
            tabBarIcon: ({ color, size, focused }) => (
              <MessagesTabIcon
                unreadCount={unreadCount}
                color={color}
                size={size}
                focused={focused}
              />
            ),
          }}
        />
      </Tabs>
    </View>
  );
}

export default function AppLayout() {
  return <AppTabs />;
}
