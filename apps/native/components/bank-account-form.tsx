import { api } from "@cozi/backend/convex/_generated/api";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Button, Spinner, useToast } from "heroui-native";
import { useState } from "react";

import { BankAccountFields } from "@/components/bank-account-fields";
import type { AccountType } from "@/components/bank-account-fields";
import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { useProfile } from "@/contexts/profile-context";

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
      <BankAccountFields
        accountType={accountType}
        setAccountType={setAccountType}
        accountNumber={accountNumber}
        setAccountNumber={setAccountNumber}
        holderName={holderName}
        setHolderName={setHolderName}
      />

      <Button
        accessibilityLabel={isLinking ? "Vinculando cuenta" : "Vincular cuenta"}
        accessibilityState={{ busy: isLinking }}
        onPress={handleLink}
        isDisabled={isLinking}
        testID="bank-account-submit"
      >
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
