import { Text } from "heroui-native";
import { Pressable } from "react-native";
import type { TextStyle } from "react-native";
import { useCoziGlassPalette } from "@/lib/cozi-glass-palette";

type FilterPillProps = {
  label: string;
  accessibilityLabel?: string;
  selected: boolean;
  onPress: () => void;
  textStyle?: TextStyle;
};

export function FilterPill({
  label,
  accessibilityLabel,
  selected,
  onPress,
  textStyle,
}: FilterPillProps) {
  const palette = useCoziGlassPalette();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      className="min-h-10 justify-center rounded-full border px-3.5 py-2"
      hitSlop={{ top: 4, bottom: 4 }}
      style={
        selected
          ? { backgroundColor: palette.accent.softHex, borderColor: "transparent" }
          : palette.glassStyle
      }
      onPress={onPress}
    >
      <Text
        className="text-[15px] font-semibold leading-[18px]"
        style={[textStyle, { color: selected ? palette.selectedText : palette.muted }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}
