import { api } from "@cozi/backend/convex/_generated/api";
import { Icon } from "@/components/icon";
import { useAction, useMutation, useQuery } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Button, Chip, Spinner, Text, useThemeColor, useToast } from "heroui-native";
import { View } from "react-native";
import Animated, {
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { Container } from "@/components/container";
import { SecurityCodeSheet } from "@/components/security-code-sheet";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { bankAccountBadge } from "@/lib/bank-account-state";
import { getErrorMessage } from "@/lib/errors";
import { firstParam } from "@/lib/search-params";

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type StepState = "done" | "active" | "pending" | "failed";

function TimelineStep({
  title,
  description,
  state,
  isLast,
}: {
  title: string;
  description: string;
  state: StepState;
  isLast?: boolean;
}) {
  const successForeground = useThemeColor("success-foreground");
  const warning = useThemeColor("warning");
  const warningForeground = useThemeColor("warning-foreground");
  const dangerForeground = useThemeColor("danger-foreground");

  const pulse = useSharedValue(1);
  useEffect(() => {
    if (state === "active") {
      pulse.value = withRepeat(
        withSequence(withTiming(1.12, { duration: 900 }), withTiming(1, { duration: 900 })),
        -1,
        true,
      );
    } else {
      pulse.value = 1;
    }
  }, [state, pulse]);

  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  return (
    <View className="flex-row gap-3">
      <View className="items-center">
        {state === "done" ? (
          <View className="h-6 w-6 items-center justify-center rounded-full bg-success">
            <Icon name="checkmark" size={14} color={successForeground} />
          </View>
        ) : state === "active" ? (
          <Animated.View
            style={pulseStyle}
            className="h-6 w-6 items-center justify-center rounded-full bg-warning"
          >
            <Icon name="time" size={14} color={warningForeground} />
          </Animated.View>
        ) : state === "failed" ? (
          <View className="h-6 w-6 items-center justify-center rounded-full bg-danger">
            <Icon name="close" size={14} color={dangerForeground} />
          </View>
        ) : (
          <View className="h-6 w-6 items-center justify-center rounded-full border border-border bg-surface-secondary">
            <View className="h-1.5 w-1.5 rounded-full bg-muted" />
          </View>
        )}
        {!isLast ? <View className="w-px flex-1 bg-border" /> : null}
      </View>

      <View className={`flex-1 ${isLast ? "" : "pb-5"}`}>
        <Text
          className={`text-sm font-medium ${state === "pending" ? "text-muted" : "text-foreground"}`}
        >
          {title}
        </Text>
        <Text className="mt-0.5 text-xs text-muted">{description}</Text>
        {state === "active" ? (
          <View className="mt-1 flex-row items-center gap-1">
            <Icon name="hourglass-outline" size={12} color={warning} />
            <Text className="text-xs font-medium text-warning-soft-foreground">
              Tiempo estimado: 1 a 5 días hábiles
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default function BankAccountStatusScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = firstParam(params.id);
  const profile = useProfile();
  const businessId = profile.business?._id;
  const personalAccounts = useQuery(api.users.listBankAccounts);

  const businessAccounts = useQuery(
    api.businesses.listBankAccounts,
    businessId ? { businessId } : "skip",
  );

  const refreshBankAccount = useAction(api.pey.actions.refreshBankAccount);
  const setActiveBankAccount = useMutation(api.users.setActiveBankAccount);
  const router = useRouter();
  const { toast } = useToast();
  const { isImmersive, baseColor, cardColor, cardBorder } = useAppTheme();

  const muted = useThemeColor("muted");
  const success = useThemeColor("success");
  const warning = useThemeColor("warning");
  const danger = useThemeColor("danger");

  const immersiveCard = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [showCodeSheet, setShowCodeSheet] = useState(false);

  const isLoading =
    personalAccounts === undefined || (businessId !== undefined && businessAccounts === undefined);

  if (isLoading) {
    return (
      <View
        className="flex-1 items-center justify-center bg-background"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Spinner accessibilityLabel="Cargando estado de la cuenta" />
      </View>
    );
  }

  const allAccounts = [...(personalAccounts ?? []), ...(businessAccounts ?? [])];

  const account = id
    ? allAccounts.find((item) => item._id === id)
    : (personalAccounts?.find((item) => item.status === "pending") ??
      personalAccounts?.[0] ??
      businessAccounts?.find((item) => item.status === "pending") ??
      businessAccounts?.[0]);

  if (!account) {
    return (
      <View
        className="flex-1 items-center justify-center gap-3 bg-background px-8"
        style={isImmersive ? { backgroundColor: baseColor } : undefined}
      >
        <Icon name="business-outline" size={32} color={muted} />
        <Text className="text-center text-lg font-semibold text-foreground">
          {id ? "Cuenta no disponible" : "Sin cuentas todavía"}
        </Text>
        <Text className="text-center text-sm text-muted">
          Agrega una CLABE desde tu perfil o negocio para recibir pagos por CoDi.
        </Text>
        <Button variant="secondary" onPress={() => router.back()}>
          <Button.Label>Volver</Button.Label>
        </Button>
      </View>
    );
  }

  const isPending = account.status === "pending";
  const ownershipConfirmed = account.ownership === null || account.ownership === "confirmed";
  const isVerified = account.status === "verified" && ownershipConfirmed;
  const isRejected = account.status === "rejected";
  const isDisabled = account.status === "disabled";
  const isFrozen = account.frozen || account.removedReason === "frozen";
  const isRemoved = Boolean(account.removedReason) && !isFrozen;

  const isOwnershipPending =
    account.ownership === "pending" && account.status === "verified" && !isRemoved && !isFrozen;

  const isOwnershipRejected = account.ownership === "rejected";
  const isBusinessAccount = businessAccounts?.some((item) => item._id === account._id) ?? false;

  const badge = bankAccountBadge(account);

  const badgeColor =
    badge.tone === "success"
      ? "success"
      : badge.tone === "warning"
        ? "warning"
        : badge.tone === "danger"
          ? "danger"
          : "default";

  const captureAnother = () => {
    if (isBusinessAccount) {
      router.push({ pathname: "/business", params: { section: "receiving-account" } });
    } else {
      router.push({ pathname: "/profile", params: { add: "1" } });
    }
  };

  const openOwnershipCheck = () => {
    router.push({ pathname: "/bank-ownership", params: { id: account._id } });
  };

  const anotherIsActive = (isBusinessAccount ? businessAccounts : personalAccounts)?.some(
    (item) => item.isActive && item._id !== account._id,
  );

  const providerHint =
    account.providerStatus === "PENDING"
      ? "En cola para enviarse a Banxico"
      : account.providerStatus === "PROCESSING"
        ? "Banxico está validando tu cuenta"
        : "En validación con Banxico";

  const removedCopy =
    account.removedReason === "claimed_elsewhere"
      ? "Otro perfil comprobó esta CLABE con el pago de $0.01. Si crees que es un error, revisa tus avisos de seguridad."
      : account.removedReason === "not_me"
        ? "La quitaste desde un aviso de seguridad. Esta cuenta ya no recibe pagos en tu perfil y abrimos un caso con soporte."
        : account.removedReason === "frozen"
          ? "Bloqueamos esta CLABE por seguridad. No puede recibir pagos."
          : account.removedReason === "support"
            ? "Soporte la retiró mientras revisa un caso. No puede recibir pagos."
            : "La quitamos de tu perfil y no recibe pagos.";

  const headline = isRemoved
    ? "Esta cuenta ya no está en tu perfil"
    : isFrozen
      ? "Esta CLABE está bloqueada por seguridad"
      : isOwnershipRejected
        ? "No pudimos comprobar esta cuenta"
        : isOwnershipPending
          ? "Falta comprobar tu cuenta"
          : account.isActive
            ? "Esta es tu cuenta activa"
            : isVerified
              ? "Tu cuenta está verificada"
              : isRejected
                ? "Banxico no pudo activar esta cuenta"
                : isDisabled
                  ? "Esta cuenta está desactivada"
                  : isPending && account.providerStatus === "PENDING"
                    ? "Tu CLABE fue recibida por Pey"
                    : "Banxico está activando tu CLABE en CoDi";

  const bannerClassName =
    isRemoved || isFrozen || isOwnershipRejected
      ? "bg-danger-soft"
      : isVerified
        ? "bg-success-soft"
        : isRejected
          ? "bg-danger-soft"
          : isDisabled
            ? "bg-surface-secondary"
            : "bg-warning-soft";

  const bannerTextClassName =
    isRemoved || isFrozen || isOwnershipRejected
      ? "text-danger-soft-foreground"
      : isVerified
        ? "text-success-soft-foreground"
        : isRejected
          ? "text-danger-soft-foreground"
          : isDisabled
            ? "text-foreground"
            : "text-warning-soft-foreground";

  const bankAccountId = account._id;
  const accountNumberMasked = account.accountNumberMasked;

  async function activateAccount() {
    setIsActivating(true);

    try {
      await setActiveBankAccount({ bankAccountId });
      toast.show({
        variant: "success",
        label: `Tus nuevos cobros llegarán a ${accountNumberMasked}`,
      });
    } finally {
      setIsActivating(false);
    }
  }

  async function handleRefresh() {
    setIsRefreshing(true);

    try {
      const result = await refreshBankAccount({ bankAccountId });

      if (result.status === "verified") {
        toast.show({
          variant: "success",
          label:
            account?.ownership === "pending"
              ? "Banxico ya la aprobó. Paga $0.01 desde esta CLABE para comprobarla."
              : "¡Tu cuenta ya está verificada!",
        });
      } else if (result.status === "rejected") {
        toast.show({
          variant: "danger",
          label: result.errorMessage ?? "Banxico rechazó esta cuenta",
        });
      } else if (result.status === "disabled") {
        toast.show({
          variant: "warning",
          label: "Esta cuenta está desactivada",
        });
      } else {
        toast.show({
          variant: "warning",
          label: "Sigue en validación con Banxico (1–5 días hábiles)",
        });
      }
    } catch (error) {
      toast.show({
        variant: "danger",
        label: getErrorMessage(error, "No pudimos revisar tu cuenta"),
      });
    } finally {
      setIsRefreshing(false);
    }
  }

  return (
    <Container className="px-5">
      <Animated.View
        entering={FadeInDown.duration(220)}
        className="mt-5 flex-row items-center gap-3 rounded-3xl bg-surface p-5"
        style={immersiveCard}
      >
        <View className="h-12 w-12 items-center justify-center rounded-full bg-surface-secondary">
          <Icon name="card-outline" size={22} color={muted} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-semibold tabular-nums text-foreground">
            {account.institution ?? (account.accountType === "clabe" ? "CLABE" : "Tarjeta")} ·{" "}
            {account.accountNumberMasked}
          </Text>
          <Text className="mt-0.5 text-xs text-muted">{account.holderName}</Text>
        </View>
        <Chip size="sm" variant="soft" color={badgeColor}>
          <Chip.Label>{badge.label}</Chip.Label>
        </Chip>
      </Animated.View>

      <Animated.View
        entering={FadeInDown.duration(240).delay(60)}
        className={`mt-4 rounded-3xl p-5 ${bannerClassName}`}
      >
        <View className="flex-row items-center gap-2">
          <Icon
            name={
              isRemoved || isFrozen
                ? "lock-closed-outline"
                : isOwnershipRejected
                  ? "alert-circle"
                  : isOwnershipPending
                    ? "shield-checkmark-outline"
                    : isVerified
                      ? "checkmark-circle"
                      : isRejected
                        ? "alert-circle"
                        : isDisabled
                          ? "information-circle-outline"
                          : "time-outline"
            }
            size={22}
            color={
              isRemoved || isFrozen || isOwnershipRejected
                ? danger
                : isVerified
                  ? success
                  : isRejected
                    ? danger
                    : isDisabled
                      ? muted
                      : warning
            }
          />
          <Text className={`flex-1 text-lg font-semibold ${bannerTextClassName}`}>{headline}</Text>
        </View>

        {isRemoved ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>{removedCopy}</Text>
        ) : isFrozen ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            Mientras esté bloqueada no puede recibir pagos. Revisa tus avisos de seguridad o
            contacta a soporte.
          </Text>
        ) : isOwnershipRejected ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            Pasaron 3 intentos de pago desde otra cuenta. Captúrala de nuevo para volver a
            intentarlo.
          </Text>
        ) : isOwnershipPending ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            Para recibir pagos, paga $0.01 desde esta CLABE. Así sabemos que es tuya. El centavo no
            se devuelve.
          </Text>
        ) : isVerified ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            {account.isActive
              ? "Aquí se depositan los pagos que recibes por CoDi."
              : account.canActivate
                ? "Tus pagos llegan a tu cuenta activa. Usa esta cuenta como activa para recibirlos aquí."
                : "Esta cuenta aún no puede recibir pagos."}
          </Text>
        ) : isRejected ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            {account.errorMessage ??
              "La CLABE o el nombre del titular no pasaron la validación de Banxico. Revisa tus datos y agrega otra CLABE."}
          </Text>
        ) : isDisabled ? (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            {account.errorMessage ??
              "Esta cuenta está desactivada y no puede recibir pagos por CoDi."}
          </Text>
        ) : (
          <Text className={`mt-3 text-sm ${bannerTextClassName}`}>
            Para recibir pagos por CoDi, Pey registra tu CLABE directamente ante Banxico. Este
            proceso tarda entre <Text className="font-semibold">1 y 5 días hábiles</Text>. Después
            te pediremos pagar $0.01 desde esta CLABE para comprobarla.
          </Text>
        )}

        {isRemoved || isFrozen ? (
          <View className="mt-4">
            <Button variant="secondary" onPress={() => router.push("/security-alerts")}>
              <Button.Label>Ver mis avisos de seguridad</Button.Label>
            </Button>
          </View>
        ) : isRejected || isOwnershipRejected ? (
          <View className="mt-4">
            <Button variant="danger" onPress={captureAnother}>
              <Button.Label>Capturar otra CLABE</Button.Label>
            </Button>
          </View>
        ) : null}
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(240).delay(120)} className="mt-6">
        <Text className="text-base font-semibold text-foreground">Tu proceso de activación</Text>
      </Animated.View>

      <Animated.View
        entering={FadeInDown.duration(240).delay(140)}
        className="mt-3 rounded-2xl bg-surface p-4"
        style={immersiveCard}
      >
        <TimelineStep
          title="CLABE enviada a Pey"
          description={`Registrada el ${formatDate(account.createdAt)}`}
          state="done"
        />
        <TimelineStep
          title="Validación con Banxico (CoDi)"
          description={
            account.status === "verified"
              ? "Banxico aprobó tu CLABE"
              : isRejected
                ? "La validación no se completó"
                : isDisabled
                  ? "Cuenta desactivada"
                  : providerHint
          }
          state={
            account.status === "verified"
              ? "done"
              : isRejected
                ? "failed"
                : isDisabled
                  ? "pending"
                  : "active"
          }
        />
        <TimelineStep
          title="Lista para recibir pagos"
          description={
            isRemoved
              ? "La quitamos de tu perfil."
              : isFrozen
                ? "Bloqueada por seguridad."
                : isOwnershipRejected
                  ? "La comprobación no se completó."
                  : isOwnershipPending
                    ? "Paga $0.01 desde esta CLABE para comprobarla y empezar a recibir."
                    : account.isActive
                      ? "Aquí se depositan tus pagos por CoDi."
                      : account.canActivate
                        ? "Úsala como cuenta activa para recibir pagos aquí."
                        : isVerified
                          ? "Esta cuenta aún no puede recibir pagos."
                          : isDisabled
                            ? "No puede recibir pagos mientras esté desactivada."
                            : anotherIsActive
                              ? "Cuando Banxico apruebe tu CLABE, paga $0.01 desde ella para comprobarla y podrás elegirla como activa."
                              : "Cuando Banxico apruebe tu CLABE, paga $0.01 desde ella para comprobarla y empezar a recibir."
          }
          state={
            isRemoved || isFrozen || isOwnershipRejected
              ? "failed"
              : isVerified
                ? "done"
                : "pending"
          }
          isLast
        />
      </Animated.View>

      {isPending && !isRemoved && !isFrozen ? (
        <Animated.View
          entering={FadeInDown.duration(240).delay(180)}
          className="mt-4 gap-3 rounded-2xl bg-surface-secondary p-4"
        >
          <View className="flex-row items-center gap-2">
            <Icon name="information-circle-outline" size={18} color={muted} />
            <Text className="text-sm font-semibold text-foreground">
              ¿Qué puedo hacer mientras tanto?
            </Text>
          </View>
          {[
            "Ya puedes enviar dinero y configurar tu perfil.",
            "No necesitas mantener la app abierta mientras Banxico la valida.",
            anotherIsActive
              ? "Tus pagos siguen llegando a tu cuenta activa. Después de comprobarla, elígela para recibir aquí."
              : "Cuando Banxico la apruebe, te pediremos pagar $0.01 desde esta CLABE para comprobarla.",
          ].map((item) => (
            <View key={item} className="flex-row gap-2">
              <Text className="text-xs text-muted">•</Text>
              <Text className="flex-1 text-xs text-muted">{item}</Text>
            </View>
          ))}
        </Animated.View>
      ) : null}

      <View className="mt-6 gap-3">
        {isOwnershipPending ? (
          <Button onPress={openOwnershipCheck}>
            <Button.Label>Comprobar mi cuenta</Button.Label>
          </Button>
        ) : null}
        {account.canActivate ? (
          <Button
            accessibilityLabel={isActivating ? "Activando cuenta" : "Usar como cuenta activa"}
            accessibilityState={{ busy: isActivating }}
            onPress={() => setShowCodeSheet(true)}
            isDisabled={isActivating}
          >
            {isActivating ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Usar como cuenta activa</Button.Label>
            )}
          </Button>
        ) : null}
        {!isRemoved && !isFrozen && !isOwnershipRejected && !isOwnershipPending ? (
          <Button
            variant={account.canActivate ? "secondary" : "primary"}
            accessibilityLabel={isRefreshing ? "Verificando estado" : "Verificar estado ahora"}
            accessibilityState={{ busy: isRefreshing }}
            onPress={handleRefresh}
            isDisabled={isRefreshing}
          >
            {isRefreshing ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>Verificar estado ahora</Button.Label>
            )}
          </Button>
        ) : null}
        {account.lastCheckedAt && !isRemoved && !isFrozen && !isOwnershipRejected ? (
          <Text className="text-center text-xs text-muted">
            Última revisión: {formatDateTime(account.lastCheckedAt)}
          </Text>
        ) : null}
        <Button variant="secondary" onPress={() => router.back()}>
          <Button.Label>Entendido</Button.Label>
        </Button>
      </View>

      <Text className="mt-6 pb-4 text-center text-xs text-muted">
        Cozi nunca guarda tu CLABE completa. La validación la hace Pey con Banxico.
      </Text>

      <SecurityCodeSheet
        visible={showCodeSheet}
        mode="confirm"
        onClose={() => setShowCodeSheet(false)}
        onVerified={activateAccount}
      />
    </Container>
  );
}
