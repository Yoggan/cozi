import { api } from "@cozi/backend/convex/_generated/api";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { Icon } from "@/components/icon";
import type { IconName } from "@/components/icon";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Image } from "expo-image";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Spinner, Text, useToast } from "heroui-native";
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FrostedFill } from "@/components/frosted-fill";
import {
  GlassField,
  PaymentHeader,
  PrimaryPillButton,
  usePaymentTheme,
} from "@/components/payment-controls";
import { ThemeBackdrop } from "@/components/theme-backdrop";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { bankAccountState, formatMexicanPhone } from "@/lib/bank-account-state";
import type { BankAccountView } from "@/lib/bank-account-state";
import { getErrorMessage } from "@/lib/errors";
import { firstParam } from "@/lib/search-params";

type OwnershipCheck = FunctionReturnType<typeof api.pey.actions.startBankOwnershipCheck>;

type LiveOwnershipCheck = NonNullable<BankAccountView["ownershipCheck"]>;

type OwnershipAttempt = OwnershipCheck | LiveOwnershipCheck;

type OwnershipReport = FunctionReturnType<typeof api.pey.actions.confirmBankOwnershipPayment>;

function OwnershipCard({
  id,
  icon,
  iconColor,
  title,
  children,
}: {
  id: string;
  icon?: IconName;
  iconColor?: string;
  title?: string;
  children: ReactNode;
}) {
  const theme = usePaymentTheme();
  const { baseColor, cardColor, cardBorder } = useAppTheme();

  return (
    <View style={{ borderRadius: 24, borderWidth: 1, borderColor: cardBorder, overflow: "hidden" }}>
      <FrostedFill baseColor={baseColor} cardColor={cardColor} id={id} />
      <View style={{ padding: 16, gap: 8 }}>
        {title ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {icon ? <Icon color={iconColor ?? theme.text} name={icon} size={18} /> : null}
            <Text style={{ flex: 1, color: theme.text, fontSize: 15, fontWeight: "600" }}>
              {title}
            </Text>
          </View>
        ) : null}
        {children}
      </View>
    </View>
  );
}

export default function BankOwnershipScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = firstParam(params.id);
  const profile = useProfile();
  const businessId = profile.business?._id;
  const personalAccounts = useQuery(api.users.listBankAccounts);

  const businessAccounts = useQuery(
    api.businesses.listBankAccounts,
    businessId ? { businessId } : "skip",
  );

  const startBankOwnershipCheck = useAction(api.pey.actions.startBankOwnershipCheck);
  const confirmBankOwnershipPayment = useAction(api.pey.actions.confirmBankOwnershipPayment);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = usePaymentTheme();
  const { toast } = useToast();

  const [check, setCheck] = useState<OwnershipAttempt | null>(null);
  const [report, setReport] = useState<OwnershipReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [phone, setPhone] = useState(profile.phone?.replaceAll(/\D/g, "").slice(-10) ?? "");
  const [phoneDraft, setPhoneDraft] = useState(phone);
  const [editingPhone, setEditingPhone] = useState(false);
  const adoptedCheck = useRef<string | null>(null);
  const validPhone = /^\d{10}$/.test(phone);

  const allAccounts = [...(personalAccounts ?? []), ...(businessAccounts ?? [])];
  const account = id ? allAccounts.find((item) => item._id === id) : undefined;
  const isBusinessAccount = Boolean(businessAccounts?.some((item) => item._id === account?._id));

  const qrString = check?.qrString ?? null;
  const generatedQr = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);
  const qrImageUrl = generatedQr ?? check?.qrImageUrl ?? null;

  // Al abrir se retoma el intento vivo. Nunca se manda un cobro solo por entrar a la pantalla.
  useEffect(() => {
    const live = account?.ownershipCheck;

    if (!live || check || adoptedCheck.current === live.checkId) {
      return;
    }

    adoptedCheck.current = live.checkId;
    setCheck(live);
  }, [account, check]);

  async function startCheck(
    method: "push" | "qr",
    options?: { phone?: string; announce?: boolean },
  ) {
    if (!account) {
      return;
    }

    setStarting(true);
    setError(null);
    setEditingPhone(false);

    try {
      const result = await startBankOwnershipCheck({
        bankAccountId: account._id,
        method,
        payerPhone: method === "push" ? (options?.phone ?? phone) : undefined,
      });

      setCheck(result);
      setReport(null);

      if (options?.announce && method === "push" && result.reused) {
        toast.show({
          variant: "warning",
          label: "Ya hay una solicitud enviada. Si no te llegó, usa el QR.",
        });
      }
    } catch (startError) {
      setError(getErrorMessage(startError, "No pudimos iniciar la comprobación"));
    } finally {
      setStarting(false);
    }
  }

  async function confirmPayment() {
    if (!account) {
      return;
    }

    setConfirming(true);
    setError(null);

    try {
      setReport(await confirmBankOwnershipPayment({ bankAccountId: account._id }));
    } catch (confirmError) {
      setError(getErrorMessage(confirmError, "No pudimos revisar tu pago"));
    } finally {
      setConfirming(false);
    }
  }

  function savePhone() {
    const digits = phoneDraft.replaceAll(/\D/g, "").slice(0, 10);

    if (digits.length !== 10) {
      toast.show({ variant: "danger", label: "Escribe un celular de 10 dígitos" });

      return;
    }

    setPhone(digits);
    setEditingPhone(false);
    void startCheck("push", { phone: digits, announce: true });
  }

  function captureAnother() {
    if (isBusinessAccount) {
      router.push({ pathname: "/business", params: { section: "receiving-account" } });

      return;
    }

    router.push({ pathname: "/profile", params: { add: "1" } });
  }

  function statusScreen() {
    if (!account) {
      return;
    }

    router.push({ pathname: "/bank-account-status", params: { id: account._id } });
  }

  if (
    personalAccounts === undefined ||
    (businessId !== undefined && businessAccounts === undefined)
  ) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.isImmersive ? theme.baseColor : theme.background,
        }}
      >
        <Spinner />
      </View>
    );
  }

  if (!account) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: theme.isImmersive ? theme.baseColor : theme.background,
        }}
      >
        <StatusBar style={theme.dark ? "light" : "dark"} />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}>
          <View style={{ width: "100%", maxWidth: 460, alignSelf: "center" }}>
            <PaymentHeader title="Comprueba tu cuenta" onBack={() => router.back()} />
          </View>
        </View>
        <View style={{ alignItems: "center", gap: 10, padding: 32 }}>
          <Icon name="card-outline" size={28} color={theme.icon} />
          <Text style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>
            Cuenta no disponible
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 13, textAlign: "center" }}>
            Esta cuenta ya no está en tu perfil.
          </Text>
        </View>
      </View>
    );
  }

  const state = bankAccountState(account);
  const checkOwnership = check && "ownership" in check ? check.ownership : null;

  const confirmed =
    checkOwnership === "confirmed" ||
    report?.ownership === "confirmed" ||
    state === "active" ||
    state === "idle";

  const rejected = !confirmed && (report?.ownership === "rejected" || state === "rejected");
  const blocked = state === "removed" || state === "frozen" || state === "disabled";
  const activation = !confirmed && !rejected && !blocked && state === "activation";
  const attempts = report?.attempts ?? account.ownershipAttempts;
  const attemptsLeft = Math.max(0, 3 - attempts);
  const unresolved = !confirmed && !rejected && Boolean(report?.unresolvedPayment);

  const mismatch =
    !confirmed &&
    !rejected &&
    !unresolved &&
    (report?.lastAttemptMismatched ?? account.ownershipLastMismatch);

  const newCheckStarted = Boolean(check && (!report || check.checkId !== report.checkId));

  // Solo es mismatch activo el del último intento; `lastAttemptMismatched` no se limpia al
  // empezar otro, así que manda el estado del intento que reportó "Ya pagué".
  const mismatchActive =
    !confirmed &&
    !rejected &&
    !unresolved &&
    (report ? report.checkStatus === "mismatched" : mismatch && !newCheckStarted);

  // QR o push solo mientras el intento sigue pagable y sin un pago ya reportado.
  const attemptPending =
    !confirmed &&
    !rejected &&
    !unresolved &&
    (report ? report.checkStatus === "pending" : Boolean(check));

  const showAttempt = attemptPending && !mismatchActive;

  const paymentNotSeen = Boolean(
    report &&
    report.checkStatus === "pending" &&
    !report.paymentSeen &&
    !report.unresolvedPayment &&
    !confirmed &&
    !rejected &&
    !mismatchActive,
  );

  const wrongAccountRejected = rejected && account.ownership === "rejected";
  const checkMethod = check?.method ?? null;
  const deepLink = showAttempt ? (check?.deepLink ?? null) : null;

  const phoneEditor = (
    <View style={{ gap: 8, marginTop: 4 }}>
      <GlassField
        autoFocus
        icon="keypad-outline"
        keyboardType="number-pad"
        label="Celular (10 dígitos)"
        onChangeText={(value) => setPhoneDraft(value.replaceAll(/\D/g, "").slice(0, 10))}
        placeholder="5512345678"
        value={phoneDraft}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          disabled={starting}
          onPress={savePhone}
          style={{
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.pillBorder,
            backgroundColor: theme.pillFill,
            paddingHorizontal: 14,
            paddingVertical: 8,
          }}
        >
          <Text style={{ color: theme.text, fontSize: 12, fontWeight: "600" }}>
            Enviar a este celular
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => setEditingPhone(false)}
          style={{ padding: 8 }}
        >
          <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: "600" }}>Cancelar</Text>
        </Pressable>
      </View>
    </View>
  );

  const explanation = (
    <OwnershipCard id="ownership-explanation" title="Paga $0.01 desde esta cuenta">
      <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
        Para que esta cuenta reciba dinero, paga $0.01 desde ella. Así sabemos que es tuya. El
        centavo no se devuelve.
      </Text>
      <Text style={{ color: theme.textMuted, fontSize: 12, lineHeight: 18 }}>
        Paga desde la app del banco de esta CLABE, no desde otra cuenta.
      </Text>
    </OwnershipCard>
  );

  const actions: Array<{ label: string; onPress: () => void }> = [];

  if (confirmed) {
    actions.push({ label: "Listo", onPress: () => router.back() });
  } else if (blocked) {
    actions.push({ label: "Entendido", onPress: () => router.back() });
  } else if (rejected) {
    actions.push({ label: "Capturar otra CLABE", onPress: captureAnother });
  } else if (activation) {
    actions.push({ label: "Ver progreso", onPress: statusScreen });
  } else if (unresolved) {
    actions.push({ label: "Entendido", onPress: () => router.back() });
  } else if (mismatchActive) {
    actions.push({
      label: "Generar otro cobro",
      // Se queda en el método anterior: cambiar a push sin pedirlo manda un aviso de más.
      onPress: () => void startCheck(checkMethod === "codi_qr" ? "qr" : validPhone ? "push" : "qr"),
    });
  } else if (!showAttempt) {
    actions.push({
      label: validPhone ? "Enviar cobro al celular" : "Mostrar QR",
      onPress: () => void startCheck(validPhone ? "push" : "qr"),
    });
  } else {
    actions.push({ label: "Ya pagué", onPress: () => void confirmPayment() });
  }

  const primarySubmitting =
    confirmed || blocked || rejected || activation || unresolved
      ? false
      : mismatchActive || !showAttempt
        ? starting
        : confirming;

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.isImmersive ? theme.baseColor : theme.background }}
    >
      <StatusBar style={theme.dark ? "light" : "dark"} />
      {theme.isImmersive && theme.backdrop ? (
        <ThemeBackdrop backdrop={theme.backdrop} height={420} />
      ) : null}

      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}>
        <View style={{ width: "100%", maxWidth: 460, alignSelf: "center" }}>
          <PaymentHeader title="Comprueba tu cuenta" onBack={() => router.back()} />
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{
          width: "100%",
          maxWidth: 460,
          alignSelf: "center",
          paddingHorizontal: 16,
          paddingTop: 20,
          paddingBottom: Math.max(insets.bottom, 20) + 8,
          gap: 12,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <OwnershipCard id="ownership-account">
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.pillFill,
              }}
            >
              <Icon name="card-outline" size={20} color={theme.icon} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>
                {account.institution ?? "CLABE"} · {account.accountNumberMasked}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12 }}>{account.holderName}</Text>
            </View>
          </View>
        </OwnershipCard>

        {confirmed ? (
          <OwnershipCard
            icon="checkmark-circle"
            iconColor={theme.successText}
            id="ownership-confirmed"
            title="Tu cuenta está comprobada"
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
              {account.isActive
                ? "Aquí se depositan los pagos que recibes por CoDi."
                : "Ya está comprobada. Para recibir aquí, úsala como cuenta activa desde el detalle de la cuenta."}
            </Text>
          </OwnershipCard>
        ) : blocked ? (
          <OwnershipCard
            icon="lock-closed-outline"
            iconColor={theme.dangerText}
            id="ownership-blocked"
            title={
              state === "frozen" ? "Esta CLABE está bloqueada" : "Esta cuenta ya no está activa"
            }
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
              {state === "frozen"
                ? "Bloqueada por seguridad. No recibe pagos. Si no reconoces este cambio, revisa tus avisos de seguridad o contacta a soporte."
                : account.removedReason
                  ? "La quitamos de tu perfil y no recibe pagos. Si no reconoces este cambio, revisa tus avisos de seguridad."
                  : "No puede recibir pagos mientras siga bloqueada o deshabilitada."}
            </Text>
          </OwnershipCard>
        ) : rejected ? (
          <OwnershipCard
            icon="close-circle"
            iconColor={theme.dangerText}
            id="ownership-rejected"
            title={
              wrongAccountRejected
                ? "No pudimos comprobar esta cuenta"
                : "Banxico no activó esta cuenta"
            }
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
              {wrongAccountRejected
                ? "Pasaron 3 intentos desde otra cuenta. Captúrala de nuevo para volver a intentarlo."
                : (account.errorMessage ??
                  "La CLABE o el nombre del titular no pasaron la validación. Captura otra CLABE.")}
            </Text>
          </OwnershipCard>
        ) : activation ? (
          <OwnershipCard
            icon="time-outline"
            iconColor={theme.warningText}
            id="ownership-activation"
            title="Tu CLABE sigue en activación"
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
              Banxico la está activando en CoDi (1 a 5 días hábiles). Cuando esté activa podrás
              pagar $0.01 desde ella para comprobarla.
            </Text>
          </OwnershipCard>
        ) : unresolved ? (
          <OwnershipCard
            icon="information-circle-outline"
            iconColor={theme.warningText}
            id="ownership-unresolved"
            title="Recibimos tu pago"
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
              Recibimos un pago, lo estamos revisando. No pagues otra vez.
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 12, lineHeight: 18 }}>
              Si necesitas ayuda, escríbenos a soporte desde Perfil.
            </Text>
          </OwnershipCard>
        ) : (
          <>
            {mismatchActive ? (
              <OwnershipCard
                icon="alert-circle-outline"
                iconColor={theme.warningText}
                id="ownership-mismatch"
                title="Pagaste desde otra cuenta"
              >
                <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
                  Intenta desde la CLABE que capturaste. Te quedan {attemptsLeft} de 3 intentos.
                </Text>
              </OwnershipCard>
            ) : null}

            {explanation}

            {showAttempt ? (
              checkMethod === "codi_qr" ? (
                <OwnershipCard id="ownership-qr" title="Escanea el QR desde tu banco">
                  {qrImageUrl ? (
                    <Image
                      accessibilityLabel="Código QR de CoDi para comprobar tu cuenta"
                      contentFit="contain"
                      source={qrImageUrl}
                      style={{
                        alignSelf: "center",
                        width: 220,
                        height: 220,
                        borderRadius: 12,
                        backgroundColor: "#FFFFFF",
                      }}
                    />
                  ) : (
                    <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                      Estamos preparando tu QR…
                    </Text>
                  )}
                  <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
                    Escanéalo desde la app del banco de esta cuenta y paga $0.01.
                  </Text>
                  {editingPhone ? (
                    phoneEditor
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      hitSlop={8}
                      onPress={() => {
                        setPhoneDraft(phone);
                        setEditingPhone(true);
                      }}
                      style={{ alignSelf: "flex-start", paddingVertical: 4 }}
                    >
                      <Text style={{ color: theme.ctaFill, fontSize: 12, fontWeight: "600" }}>
                        {phone ? "Usar otro celular" : "Mandar a mi celular"}
                      </Text>
                    </Pressable>
                  )}
                </OwnershipCard>
              ) : (
                <OwnershipCard id="ownership-push" title="Cobro enviado a tu celular">
                  <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
                    {validPhone
                      ? `Te enviamos una solicitud CoDi por $0.01 a ${formatMexicanPhone(phone)}. Ábrela en la app de tu banco y confírmala.`
                      : "Escríbenos el celular donde tienes activa esta cuenta para mandarte el cobro."}
                  </Text>

                  {editingPhone ? (
                    phoneEditor
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      hitSlop={8}
                      onPress={() => {
                        setPhoneDraft(phone);
                        setEditingPhone(true);
                      }}
                      style={{ alignSelf: "flex-start", paddingVertical: 4 }}
                    >
                      <Text style={{ color: theme.ctaFill, fontSize: 12, fontWeight: "600" }}>
                        Cambiar celular
                      </Text>
                    </Pressable>
                  )}
                </OwnershipCard>
              )
            ) : mismatchActive ? null : (
              <OwnershipCard
                icon="shield-checkmark-outline"
                iconColor={theme.icon}
                id="ownership-start"
                title="Comprobemos que esta cuenta es tuya"
              >
                <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19 }}>
                  {validPhone
                    ? `Te enviaremos un cobro CoDi de $0.01 a ${formatMexicanPhone(phone)}. Ábrelo en la app de tu banco y págalo desde esta CLABE.`
                    : "Escríbenos el celular donde tienes activa esta cuenta para mandarte el cobro."}
                </Text>
                {editingPhone ? (
                  phoneEditor
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => {
                      setPhoneDraft(phone);
                      setEditingPhone(true);
                    }}
                    style={{ alignSelf: "flex-start", paddingVertical: 4 }}
                  >
                    <Text style={{ color: theme.ctaFill, fontSize: 12, fontWeight: "600" }}>
                      {phone ? "Cambiar celular" : "Escribir mi celular"}
                    </Text>
                  </Pressable>
                )}
              </OwnershipCard>
            )}
          </>
        )}

        {error && !confirmed && !blocked && !rejected && !activation && !unresolved ? (
          <Text style={{ color: theme.dangerText, fontSize: 12, lineHeight: 18 }}>{error}</Text>
        ) : null}

        {paymentNotSeen ? (
          <Text
            style={{ color: theme.textMuted, fontSize: 13, lineHeight: 19, textAlign: "center" }}
          >
            Aún no vemos tu pago. Puede tardar unos minutos.
          </Text>
        ) : null}

        {showAttempt && !confirmed ? (
          <Text style={{ color: theme.caption, fontSize: 12, lineHeight: 18, textAlign: "center" }}>
            Si acabas de pagar, espera unos segundos y toca “Ya pagué”.
          </Text>
        ) : null}

        <PrimaryPillButton
          isDisabled={primarySubmitting}
          isSubmitting={primarySubmitting}
          label={actions[0].label}
          onPress={actions[0].onPress}
        />

        {deepLink ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void Linking.openURL(deepLink).catch(() => {
                toast.show({
                  variant: "danger",
                  label: "No pudimos abrir CoDi. Usa el QR de esta pantalla.",
                });
              });
            }}
            style={({ pressed }) => ({
              alignItems: "center",
              borderRadius: 999,
              borderWidth: 1,
              borderColor: theme.pillBorder,
              backgroundColor: theme.pillFill,
              paddingVertical: 12,
              opacity: pressed ? 0.82 : 1,
            })}
          >
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: "600" }}>Abrir CoDi</Text>
          </Pressable>
        ) : null}

        {!confirmed &&
        !blocked &&
        !rejected &&
        !activation &&
        !unresolved &&
        !mismatchActive &&
        checkMethod !== "codi_qr" &&
        (showAttempt || validPhone) ? (
          <Pressable
            accessibilityRole="button"
            disabled={starting}
            onPress={() => void startCheck("qr")}
            style={{ alignItems: "center", paddingVertical: 8 }}
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, fontWeight: "600" }}>
              ¿No te llegó? Ver QR
            </Text>
          </Pressable>
        ) : null}

        {!confirmed ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.back()}
            style={{ alignItems: "center", paddingVertical: 6 }}
          >
            <Text style={{ color: theme.caption, fontSize: 13, fontWeight: "600" }}>Después</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}
