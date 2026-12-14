import { Pressable, Text, View } from "react-native";

import { Icon } from "@/components/icon";
import { usePaymentTheme } from "@/components/payment-controls";

type QuantityProps = {
  name: string;
  quantity: number;
  disableAdd: boolean;
  disableRemove: boolean;
  onStep: (delta: 1 | -1) => void;
};

export function ProductQuantity({
  name,
  quantity,
  disableAdd,
  disableRemove,
  onStep,
}: QuantityProps) {
  const theme = usePaymentTheme();

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 48,
        paddingHorizontal: 6,
      }}
    >
      <QuantityButton
        disabled={disableRemove}
        icon="remove"
        label={`Quitar uno de ${name}`}
        onPress={() => onStep(-1)}
      />
      <Text
        accessibilityLabel={`${name}, cantidad ${quantity}`}
        accessibilityLiveRegion="polite"
        style={{
          minWidth: 20,
          textAlign: "center",
          color: theme.text,
          fontSize: 15,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {quantity}
      </Text>
      <QuantityButton
        disabled={disableAdd}
        icon="add"
        label={`Agregar uno de ${name}`}
        onPress={() => onStep(1)}
      />
    </View>
  );
}

function QuantityButton({
  disabled,
  icon,
  label,
  onPress,
}: {
  disabled: boolean;
  icon: "add" | "remove";
  label: string;
  onPress: () => void;
}) {
  const theme = usePaymentTheme();

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: theme.pillFill,
        borderWidth: 1,
        borderColor: theme.pillBorder,
        opacity: disabled ? 0.35 : pressed ? 0.6 : 1,
      })}
    >
      <Icon name={icon} size={16} color={theme.text} />
    </Pressable>
  );
}
