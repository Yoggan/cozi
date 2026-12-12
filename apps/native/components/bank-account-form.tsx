import { api } from "@cozi/backend/convex/_generated/api";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Button, Input, Label, Spinner, Text, TextField, useToast } from "heroui-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { useProfile } from "@/contexts/profile-context";

type AccountType = "clabe" | "card";

function TypeButton({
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
      onPress={onPress}
      className={`flex-1 items-center rounded-xl py-2.5 ${active ? "bg-surface" : ""}`}
    >
      <Text className={`text-sm font-medium ${active ? "text-foreground" : "text-muted"}`}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Vincula una CLABE o tarjeta personal en Pey. */
export function BankAccountForm({
  onLinked,
}: {
  onLinked: (
    result: FunctionReturnType<typeof api.pey.actions.linkBankAccount>,
  ) => Promise<void> | void;
}) {
  const profile = useProfile();
  const linkBankAccount = useAction(api.pey.actions.linkBankAccount);
  const { toast } = useToast();
  const [accountType, setAccountType] = useState<AccountType>("clabe");
  const [accountNumber, setAccountNumber] = useState("");
  const [holderName, setHolderName] = useState(profile.displayName);
  const [isLinking, setIsLinking] = useState(false);
  const [showCodeSheet, setShowCodeSheet] = useState(false);

  function handleLink() {
    const digits = accountNumber.replaceAll(/[\s-]/g, "");

    if (!digits) {
      toast.show({ variant: "danger", label: "Escribe el número de cuenta" });

      return;
    }

    setShowCodeSheet(true);
  }

  async function linkAccount() {
    const digits = accountNumber.replaceAll(/[\s-]/g, "");

    setIsLinking(true);

    try {
      const result = await linkBankAccount({
        accountType,
        accountNumber: digits,
        holderName: holderName.trim(),
        setDefault: true,
      });

      setAccountNumber("");
      await onLinked(result);
    } finally {
      setIsLinking(false);
    }
  }

  return (
    <>
      <View className="flex-row rounded-xl bg-surface-secondary p-1">
        <TypeButton
          active={accountType === "clabe"}
          label="CLABE"
          onPress={() => setAccountType("clabe")}
        />
        <TypeButton
          active={accountType === "card"}
          label="Tarjeta"
          onPress={() => setAccountType("card")}
        />
      </View>

      <TextField>
        <Label>{accountType === "clabe" ? "CLABE (18 dígitos)" : "Número de tarjeta"}</Label>
        <Input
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
          value={holderName}
          onChangeText={setHolderName}
          autoCapitalize="words"
          testID="bank-account-holder"
        />
      </TextField>

      <Button onPress={handleLink} isDisabled={isLinking} testID="bank-account-submit">
        {isLinking ? (
          <Spinner size="sm" color="default" />
        ) : (
          <Button.Label>Vincular cuenta</Button.Label>
        )}
      </Button>

      <SecurityCodeSheet
        visible={showCodeSheet}
        mode="confirm"
        onClose={() => setShowCodeSheet(false)}
        onVerified={linkAccount}
      />
    </>
  );
}
