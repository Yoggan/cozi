import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Button, Input, Label, Spinner, TextField, useToast } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";

import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { useProfile } from "@/contexts/profile-context";

/** Vincula una CLABE en Pey. Las tarjetas ya vinculadas se siguen mostrando. */
export function BankAccountForm({
  businessId,
  initialHolderName,
  submitLabel = "Vincular cuenta",
  onLinked,
}: {
  businessId?: Id<"businesses">;
  initialHolderName?: string;
  submitLabel?: string;
  onLinked: (
    result: FunctionReturnType<typeof api.pey.actions.linkBankAccount>,
  ) => Promise<void> | void;
}) {
  const profile = useProfile();
  const linkBankAccount = useAction(api.pey.actions.linkBankAccount);
  const { toast } = useToast();
  const [accountNumber, setAccountNumber] = useState("");
  const [holderName, setHolderName] = useState(initialHolderName ?? profile.displayName);
  const [isLinking, setIsLinking] = useState(false);
  const [showCodeSheet, setShowCodeSheet] = useState(false);

  function handleLink() {
    const digits = accountNumber.replaceAll(/[\s-]/g, "");

    if (digits.length !== 18) {
      toast.show({ variant: "danger", label: "La CLABE debe tener 18 dígitos" });

      return;
    }

    setShowCodeSheet(true);
  }

  async function linkAccount() {
    const digits = accountNumber.replaceAll(/[\s-]/g, "");

    setIsLinking(true);

    try {
      const result = await linkBankAccount({
        accountType: "clabe",
        accountNumber: digits,
        holderName: holderName.trim(),
        businessId,
        setDefault: true,
      });

      setAccountNumber("");
      await onLinked(result);
    } finally {
      setIsLinking(false);
    }
  }

  return (
    <View className="gap-3">
      <TextField>
        <Label>CLABE de 18 dígitos</Label>
        <Input
          accessibilityLabel="CLABE de 18 dígitos"
          autoCapitalize="none"
          keyboardType="number-pad"
          maxLength={18}
          onChangeText={setAccountNumber}
          placeholder="012180000000000000"
          testID="bank-account-number"
          value={accountNumber}
        />
      </TextField>

      <TextField>
        <Label>Nombre del titular</Label>
        <Input
          accessibilityLabel="Nombre del titular"
          autoCapitalize="words"
          onChangeText={setHolderName}
          testID="bank-account-holder"
          value={holderName}
        />
      </TextField>

      <Button
        accessibilityLabel={
          isLinking
            ? businessId
              ? "Vinculando cuenta del negocio"
              : "Vinculando cuenta"
            : submitLabel
        }
        accessibilityState={{ busy: isLinking }}
        isDisabled={isLinking}
        onPress={handleLink}
        testID="bank-account-submit"
      >
        {isLinking ? (
          <Spinner color="default" size="sm" />
        ) : (
          <Button.Label>{submitLabel}</Button.Label>
        )}
      </Button>

      <SecurityCodeSheet
        visible={showCodeSheet}
        mode="confirm"
        onClose={() => setShowCodeSheet(false)}
        onVerified={linkAccount}
      />
    </View>
  );
}
