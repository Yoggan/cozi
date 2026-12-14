import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useMutation, useQuery } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  Button,
  Chip,
  cn,
  Input,
  Label,
  Spinner,
  Switch,
  Text,
  TextField,
  useThemeColor,
  useToast,
} from "heroui-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";

import { BankAccountForm } from "@/components/bank-account-form";
import { BankAccountRow } from "@/components/bank-account-row";
import { Container } from "@/components/container";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { bankAccountDestination } from "@/lib/bank-account-state";
import type { BankAccountView } from "@/lib/bank-account-state";
import { firstParam } from "@/lib/search-params";

type Status = "active" | "paused";

type SaleToggle = "acceptingOrders" | "tipsEnabled";

function OptionButton({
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

export default function BusinessScreen() {
  const profile = useProfile();
  const business = profile.business;
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string }>();
  const section = firstParam(params.section);
  const updateBusiness = useMutation(api.businesses.update);

  const accounts = useQuery(
    api.businesses.listBankAccounts,
    business ? { businessId: business._id } : "skip",
  );

  const billing = useQuery(api.billing.invoices.isBillingEnabled, {});

  const { toast } = useToast();
  const { accent, isImmersive, cardColor, cardBorder } = useAppTheme();
  const muted = useThemeColor("muted");

  const [name, setName] = useState(business?.name ?? "");
  const [category, setCategory] = useState(business?.category ?? "");
  const [status, setStatus] = useState<Status>(business?.status ?? "active");
  const [isSaving, setIsSaving] = useState(false);
  const [pendingToggle, setPendingToggle] = useState<SaleToggle | null>(null);
  const [showAccountForm, setShowAccountForm] = useState(section === "receiving-account");

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;
  const iconMuted = isImmersive ? "rgba(255,255,255,0.70)" : muted;

  async function handleSave() {
    if (!business) {
      return;
    }

    setIsSaving(true);

    try {
      await updateBusiness({
        businessId: business._id,
        name: name.trim(),
        category: category.trim(),
        status,
      });
      toast.show({ variant: "success", label: "Negocio actualizado" });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: error instanceof Error ? error.message : "No pudimos guardar tu negocio",
      });
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSaleToggle(field: SaleToggle, value: boolean) {
    if (!business) {
      return;
    }

    setPendingToggle(field);

    try {
      await updateBusiness(
        field === "acceptingOrders"
          ? { businessId: business._id, acceptingOrders: value }
          : { businessId: business._id, tipsEnabled: value },
      );
      toast.show({
        variant: "success",
        label:
          field === "acceptingOrders"
            ? value
              ? "Pedidos activados"
              : "Pedidos pausados"
            : value
              ? "Propinas activadas"
              : "Propinas desactivadas",
      });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: error instanceof Error ? error.message : "No pudimos actualizar tus ventas",
      });
    } finally {
      setPendingToggle(null);
    }
  }

  function openAccount(account: BankAccountView) {
    const destination = bankAccountDestination(account);

    if (destination === "ownership") {
      router.push({ pathname: "/bank-ownership", params: { id: account._id } });
    } else if (destination === "status") {
      router.push({ pathname: "/bank-account-status", params: { id: account._id } });
    }
  }

  if (!business) {
    return (
      <Container className="px-5 pt-6">
        <Text className="text-sm text-muted">Todavía no tienes un negocio.</Text>
      </Container>
    );
  }

  const profileSettings = (
    <Animated.View
      entering={FadeInDown.duration(220).delay(60)}
      className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
      style={glass}
    >
      <TextField>
        <Label>Nombre del negocio</Label>
        <Input
          accessibilityLabel="Nombre del negocio"
          value={name}
          onChangeText={setName}
          autoCapitalize="words"
        />
      </TextField>

      <TextField>
        <Label>Categoría</Label>
        <Input
          accessibilityLabel="Categoría"
          value={category}
          onChangeText={setCategory}
          placeholder="Ej. Cafetería"
        />
      </TextField>

      <View>
        <Text className="mb-2 text-sm font-medium text-foreground" style={textPrimary}>
          Estado
        </Text>
        <View className="flex-row rounded-xl bg-surface-secondary p-1">
          <OptionButton
            active={status === "active"}
            label="Activo"
            onPress={() => setStatus("active")}
          />
          <OptionButton
            active={status === "paused"}
            label="Pausado"
            onPress={() => setStatus("paused")}
          />
        </View>
        <Text className="mt-2 text-xs text-muted" style={textSecondary}>
          Pausado desactiva el cobro del negocio.
        </Text>
      </View>

      <Button
        accessibilityLabel={isSaving ? "Guardando cambios" : "Guardar cambios"}
        accessibilityState={{ busy: isSaving }}
        isDisabled={isSaving}
        onPress={handleSave}
      >
        {isSaving ? (
          <Spinner size="sm" color="default" />
        ) : (
          <Button.Label>Guardar cambios</Button.Label>
        )}
      </Button>
    </Animated.View>
  );

  const orderSettings = (
    <Animated.View
      entering={FadeInDown.duration(220).delay(90)}
      className={cn("mt-4 gap-4 rounded-2xl p-4", !isImmersive && "bg-surface")}
      style={glass}
    >
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
            Aceptando pedidos
          </Text>
          <Text className="mt-1 text-xs leading-5 text-muted" style={textSecondary}>
            Obligatorio para cobrar con CoDi. Si está apagado, tus clientes no pueden pagar.
          </Text>
        </View>
        <Switch
          accessibilityLabel="Aceptando pedidos"
          isSelected={business.acceptingOrders}
          isDisabled={pendingToggle !== null}
          onSelectedChange={(value) => handleSaleToggle("acceptingOrders", value)}
        />
      </View>

      <View className="flex-row items-center gap-3 border-t border-border pt-4">
        <View className="flex-1">
          <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
            Aceptar propinas
          </Text>
          <Text className="mt-1 text-xs leading-5 text-muted" style={textSecondary}>
            Permite que tus clientes agreguen propina al pagar.
          </Text>
        </View>
        <Switch
          accessibilityLabel="Aceptar propinas"
          isSelected={business.tipsEnabled}
          isDisabled={pendingToggle !== null}
          onSelectedChange={(value) => handleSaleToggle("tipsEnabled", value)}
        />
      </View>
    </Animated.View>
  );

  const receivingAccountSettings = (
    <>
      <Animated.View
        entering={FadeInDown.duration(220).delay(140)}
        className="mt-6 flex-row items-center justify-between gap-3"
      >
        <View className="flex-1">
          <Text className="text-lg font-semibold text-foreground" style={textPrimary}>
            Cuenta para recibir
          </Text>
          <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
            Cozi solo guarda los últimos dígitos. Pey conserva el número completo.
          </Text>
        </View>
        <Button
          className="min-h-12"
          accessibilityLabel={
            showAccountForm ? "Cerrar formulario de cuenta bancaria" : "Vincular cuenta bancaria"
          }
          accessibilityState={{ expanded: showAccountForm }}
          size="sm"
          variant="secondary"
          onPress={() => setShowAccountForm((value) => !value)}
        >
          <Button.Label>{showAccountForm ? "Cerrar" : "Vincular"}</Button.Label>
        </Button>
      </Animated.View>

      {showAccountForm ? (
        <Animated.View
          entering={FadeInDown.duration(220)}
          className={cn("mt-3 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
          style={glass}
        >
          <BankAccountForm
            businessId={business._id}
            initialHolderName={business.name}
            onLinked={(result) => {
              setShowAccountForm(false);
              router.push({
                pathname: "/bank-ownership",
                params: { id: result.bankAccountId },
              });
            }}
            submitLabel="Vincular cuenta del negocio"
          />
        </Animated.View>
      ) : null}

      <Animated.View
        entering={FadeInDown.duration(220).delay(160)}
        className={cn("mt-3 rounded-2xl px-4", !isImmersive && "bg-surface")}
        style={glass}
      >
        {accounts === undefined ? (
          <View
            className="py-6"
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Cargando cuentas"
            accessibilityState={{ busy: true }}
          >
            <Text className="text-center text-sm text-muted" style={textSecondary}>
              Cargando cuentas…
            </Text>
          </View>
        ) : accounts.length === 0 ? (
          <View className="items-center py-8">
            <Icon name="card-outline" size={24} color={iconMuted} />
            <Text className="mt-2 text-sm font-medium text-foreground" style={textPrimary}>
              Sin cuenta de negocio
            </Text>
            <Text className="mt-1 text-center text-xs text-muted" style={textSecondary}>
              Vincula y comprueba tu CLABE para que tus clientes puedan pagarte.
            </Text>
          </View>
        ) : (
          accounts.map((account, index) => (
            <View key={account._id} className={index > 0 ? "border-t border-border" : undefined}>
              <BankAccountRow
                account={account}
                onPress={bankAccountDestination(account) ? () => openAccount(account) : undefined}
              />
            </View>
          ))
        )}
      </Animated.View>
    </>
  );

  const focusAccount = section === "receiving-account";
  const focusSalesSettings = section === "orders" || section === "business-status";

  const ordersFirst = section === "orders";

  const salesSettings = (
    <>
      {ordersFirst ? orderSettings : profileSettings}
      {ordersFirst ? profileSettings : orderSettings}
    </>
  );

  return (
    <Container className="px-5 pt-4">
      <Animated.View
        entering={FadeInDown.duration(220)}
        className={cn("flex-row items-center gap-4 rounded-3xl p-5", !isImmersive && "bg-surface")}
        style={glass}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: accent.softHex,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="business" size={22} color={accent.hex} />
        </View>
        <View className="flex-1">
          <Text className="text-lg font-semibold text-foreground" style={textPrimary}>
            {business.name}
          </Text>
          <Text className="mt-0.5 text-sm text-muted" style={textSecondary}>
            {business.handle ? `@${business.handle}` : "Sin @handle"}
          </Text>
        </View>
        <Chip size="sm" variant="soft" color={business.status === "active" ? "success" : "warning"}>
          <Chip.Label>{business.status === "active" ? "Activo" : "Pausado"}</Chip.Label>
        </Chip>
      </Animated.View>

      {focusAccount ? receivingAccountSettings : null}
      {focusSalesSettings ? salesSettings : null}

      <Animated.View
        entering={FadeInDown.duration(220).delay(30)}
        className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
        style={glass}
      >
        <View>
          <Text className="text-base font-semibold text-foreground" style={textPrimary}>
            Ventas
          </Text>
          <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
            Toma pedidos en el local y cobra con CoDi.
          </Text>
        </View>
        <Button onPress={() => router.push("/business-order")}>
          <Button.Label>Nuevo pedido</Button.Label>
        </Button>
        <Button variant="secondary" onPress={() => router.push("/business-orders")}>
          <Button.Label>Pedidos</Button.Label>
        </Button>
      </Animated.View>

      {focusSalesSettings ? null : salesSettings}

      {billing?.enabled ? (
        <Animated.View entering={FadeInDown.duration(220).delay(120)}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/business-billing")}
            className={cn(
              "mt-4 flex-row items-center gap-3 rounded-2xl p-4",
              !isImmersive && "bg-surface",
            )}
            style={glass}
          >
            <View
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                backgroundColor: accent.softHex,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="receipt-outline" size={19} color={accent.hex} />
            </View>
            <View className="flex-1">
              <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
                Cobro mensual
              </Text>
              <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
                Uso del mes y facturas de Cozi negocios
              </Text>
            </View>
            <Icon name="chevron-forward" size={18} color={iconMuted} />
          </Pressable>
        </Animated.View>
      ) : null}

      <Animated.View entering={FadeInDown.duration(220).delay(120)}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/business-catalog")}
          className={cn(
            "mt-4 flex-row items-center gap-3 rounded-2xl p-4",
            !isImmersive && "bg-surface",
          )}
          style={glass}
        >
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: accent.softHex,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="pricetags" size={19} color={accent.hex} />
          </View>
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground" style={textPrimary}>
              Catálogo
            </Text>
            <Text className="mt-0.5 text-xs text-muted" style={textSecondary}>
              Productos, precios y disponibilidad
            </Text>
          </View>
          <Icon name="chevron-forward" size={18} color={iconMuted} />
        </Pressable>
      </Animated.View>

      {focusAccount ? null : receivingAccountSettings}

      <View
        className={cn(
          "mt-4 flex-row items-start gap-2 rounded-2xl px-4 py-3",
          !isImmersive && "bg-surface",
        )}
        style={glass}
      >
        <Icon name="information-circle-outline" size={16} color={muted} />
        <Text className="flex-1 text-xs leading-5 text-muted" style={textSecondary}>
          Para cobrar con CoDi necesitas una cuenta verificada del negocio. Tu @handle no se puede
          cambiar por ahora.
        </Text>
      </View>
    </Container>
  );
}
