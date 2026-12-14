import { Icon } from "@/components/icon";
import { ImpactFeedbackStyle, impactAsync } from "expo-haptics";
import { Platform, Pressable } from "react-native";
import Animated, { FadeOut, ZoomIn } from "react-native-reanimated";
import { useThemeColor } from "heroui-native";

import { useAppTheme } from "@/contexts/app-theme-context";

export function ThemeToggle() {
  const { toggleTheme, isLight } = useAppTheme();
  const color = useThemeColor("foreground");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isLight ? "Cambiar a modo oscuro" : "Cambiar a modo claro"}
      onPress={() => {
        if (Platform.OS === "ios") {
          void impactAsync(ImpactFeedbackStyle.Light);
        }

        toggleTheme();
      }}
      className="size-12 items-center justify-center"
    >
      {isLight ? (
        <Animated.View key="moon" entering={ZoomIn} exiting={FadeOut}>
          <Icon name="moon" size={20} color={color} />
        </Animated.View>
      ) : (
        <Animated.View key="sun" entering={ZoomIn} exiting={FadeOut}>
          <Icon name="sunny" size={20} color={color} />
        </Animated.View>
      )}
    </Pressable>
  );
}
