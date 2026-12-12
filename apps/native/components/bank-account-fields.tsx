import { Input, Label, Text, TextField } from "heroui-native";
import { Pressable, View } from "react-native";

export type AccountType = "clabe" | "card";

export function OptionButton({
  active,
  label,
  onPress,
}: {
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={`min-h-12 flex-1 items-center justify-center rounded-xl py-2.5 ${active ? "bg-surface" : ""}`}
    >
      <Text className={`text-sm font-medium ${active ? "text-foreground" : "text-muted"}`}>
        {label}
      </Text>
    </Pressable>
  );
}

export function BankAccountFields({
  accountType,
  setAccountType,
  accountNumber,
  setAccountNumber,
  holderName,
  setHolderName,
}: {
  accountType: AccountType;
  setAccountType: (value: AccountType) => void;
  accountNumber: string;
  setAccountNumber: (value: string) => void;
  holderName: string;
  setHolderName: (value: string) => void;
}) {
  const numberLabel =
    accountType === "clabe" ? "CLABE de 18 dígitos" : "Número de tarjeta de débito";

  return (
    <>
      <View className="flex-row rounded-xl bg-surface-secondary p-1">
        <OptionButton
          active={accountType === "clabe"}
          label="CLABE"
          onPress={() => setAccountType("clabe")}
        />
        <OptionButton
          active={accountType === "card"}
          label="Tarjeta"
          onPress={() => setAccountType("card")}
        />
      </View>

      <TextField>
        <Label>{numberLabel}</Label>
        <Input
          accessibilityLabel={numberLabel}
          value={accountNumber}
          onChangeText={setAccountNumber}
          placeholder={accountType === "clabe" ? "012180000000000000" : "4111 1111 1111 1111"}
          keyboardType="number-pad"
          autoCapitalize="none"
          testID="bank-account-number"
        />
      </TextField>

      <TextField>
        <Label>Nombre del titular</Label>
        <Input
          accessibilityLabel="Nombre del titular"
          value={holderName}
          onChangeText={setHolderName}
          autoCapitalize="words"
          testID="bank-account-holder"
        />
      </TextField>
    </>
  );
}
