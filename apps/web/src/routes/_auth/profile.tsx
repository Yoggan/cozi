import { api } from "@cozi/backend/convex/_generated/api";
import { AVATAR_MAX_BYTES, AVATAR_MAX_SIDE } from "@cozi/backend/image-upload";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import type { ComponentType } from "react";
import {
  BankIcon,
  CaretRightIcon,
  LifebuoyIcon,
  ShieldCheckIcon,
  StorefrontIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { z } from "zod";

import { AccountSwitcher } from "@/components/account-switcher";
import Appearance from "@/components/appearance";
import { Avatar, Field, Form, field } from "@/components/cozi";
import { ProfileCodeCard } from "@/components/profile-code-card";
import { SecurityCodeDialog } from "@/components/security-code-dialog";
import SignOutForm from "@/components/sign-out-form";
import { bankAccountState } from "@/lib/bank-accounts";
import { useProfile } from "@/lib/profile";
import { resizeImageFile } from "@/lib/resize-image";

export const Route = createFileRoute("/_auth/profile")({ component: ProfilePage });

type MenuLink = {
  to: "/accounts" | "/contacts" | "/business" | "/refund-support";
  title: string;
  detail: string;
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
};

function ProfilePage() {
  const profile = useProfile();
  const accounts = useQuery(api.users.listBankAccounts);
  const update = useMutation(api.users.updateProfile);
  const uploadUrl = useMutation(api.users.generateAvatarUploadUrl);
  const setAvatar = useMutation(api.users.setAvatar);
  const removeAvatar = useMutation(api.users.removeAvatar);
  const securityPhone = useQuery(api.securityPhone.status, {});
  const [securityOpen, setSecurityOpen] = useState(false);
  const personal = profile.accountType === "personal";

  const receiving =
    accounts?.find((account) => account.isActive) ?? (accounts?.length ? accounts[0] : undefined);

  const receivingState = receiving ? bankAccountState(receiving) : null;

  const accountDetail = receivingState
    ? `${receivingState.label} · CoDi`
    : profile.hasReceivingAccount
      ? "Verificada · CoDi"
      : profile.hasPendingBankAccount
        ? "En revisión"
        : "Tu CLABE solo se comparte con Pey";

  const menu: Array<MenuLink> = [
    {
      to: "/accounts",
      title: personal ? "Cuenta para recibir" : "Cuenta del negocio",
      detail: accountDetail,
      Icon: BankIcon,
    },
    ...(personal
      ? [
          {
            to: "/contacts" as const,
            title: "Contactos",
            detail: "Envía o cobra en un toque",
            Icon: UsersThreeIcon,
          },
        ]
      : []),
    {
      to: "/business",
      title: "Mi negocio",
      detail: profile.business
        ? `${profile.business.name}${profile.business.handle ? ` · @${profile.business.handle}` : ""}`
        : "Publica tu catálogo y cobra",
      Icon: StorefrontIcon,
    },
    ...(profile.refundAccess?.canReview
      ? [
          {
            to: "/refund-support" as const,
            title: "Casos de reembolso",
            detail: "Revisa y decide solicitudes",
            Icon: LifebuoyIcon,
          },
        ]
      : []),
  ];

  return (
    <main id="contenido" className="page">
      <h1 className="page-title">Perfil</h1>
      <section className="panel flex items-center gap-4">
        <Avatar name={profile.displayName} src={profile.avatarUrl} size="lg" />
        <div className="min-w-0">
          <h2 className="text-[1.375rem] leading-tight font-semibold tracking-tight break-words">
            {profile.displayName}
          </h2>
          <p className="break-words text-muted-foreground">
            @{profile.handle} · {personal ? "Personal" : "Negocio"}
          </p>
          {profile.bio && <p className="mt-1 text-sm">{profile.bio}</p>}
        </div>
      </section>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          {personal && profile.handle && (
            <ProfileCodeCard
              handle={profile.handle}
              canReceive={profile.hasReceivingAccount}
              pending={profile.hasPendingBankAccount}
            />
          )}
          <nav aria-label="Opciones de cuenta" className="panel overflow-hidden p-0 sm:p-0">
            <ul className="divide-y">
              {menu.map(({ to, title, detail, Icon }) => (
                <li key={to}>
                  <Link to={to} className="menu-row">
                    <span className="icon-chip">
                      <Icon aria-hidden className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{title}</span>
                      <span className="block break-words text-sm text-muted-foreground">
                        {detail}
                      </span>
                    </span>
                    <CaretRightIcon aria-hidden className="size-5 text-muted-foreground" />
                  </Link>
                </li>
              ))}
              <li>
                <button type="button" className="menu-row" onClick={() => setSecurityOpen(true)}>
                  <span className="icon-chip">
                    <ShieldCheckIcon aria-hidden className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">Teléfono de seguridad</span>
                    <span className="block break-words text-sm text-muted-foreground">
                      {securityPhone === undefined
                        ? "Consultando teléfono…"
                        : (securityPhone?.maskedPhone ?? "Agrégalo para proteger tus cobros")}
                    </span>
                  </span>
                  <CaretRightIcon aria-hidden className="size-5 text-muted-foreground" />
                </button>
              </li>
            </ul>
          </nav>
          <AccountSwitcher />
        </div>
        <div className="min-w-0 space-y-6">
          <Form
            submit="Guardar perfil"
            onSubmit={async (data) => {
              await update({
                displayName: field(data, "displayName"),
                bio: field(data, "bio"),
              });
              toast.success("Perfil actualizado");
            }}
          >
            <h2 className="section-title">Editar perfil</h2>
            <Field
              name="displayName"
              label="Tu nombre"
              defaultValue={profile.displayName}
              minLength={2}
              maxLength={50}
              required
            />
            <Field
              name="bio"
              label="Biografía (opcional)"
              defaultValue={profile.bio ?? ""}
              maxLength={160}
            />
          </Form>
          <section className="panel stack">
            <Form
              className="stack"
              submit="Guardar foto"
              variant="secondary"
              fallback="No pudimos guardar tu foto."
              onSubmit={async (data) => {
                const photo = data.get("photo");

                if (
                  !photo ||
                  typeof photo === "string" ||
                  !photo.type.startsWith("image/") ||
                  photo.size === 0
                ) {
                  throw new ConvexError("Elige una imagen.");
                }

                const resized = await resizeImageFile(photo, AVATAR_MAX_SIDE, AVATAR_MAX_BYTES);

                const response = await fetch(await uploadUrl({}), {
                  method: "POST",
                  headers: { "Content-Type": resized.type },
                  body: resized,
                });

                if (!response.ok) {
                  throw new Error("Falló la carga de la imagen");
                }

                const { storageId } = z
                  .object({
                    storageId: z.custom<Parameters<typeof setAvatar>[0]["storageId"]>(
                      (value) => typeof value === "string",
                    ),
                  })
                  .parse(await response.json());

                const result = await setAvatar({ storageId, expectedUserId: profile._id });

                if (result.status === "rejected") {
                  throw new ConvexError(result.message);
                }

                toast.success("Foto actualizada");
              }}
            >
              <h2 className="section-title">Foto de perfil</h2>
              <Field name="photo" label="Elige una imagen" type="file" accept="image/*" required />
            </Form>
            {profile.avatarUrl && (
              <Form
                className="stack"
                submit="Quitar foto"
                variant="ghost"
                onSubmit={() => removeAvatar({})}
              />
            )}
          </section>
          <Appearance />
          <SignOutForm />
        </div>
      </div>
      <SecurityCodeDialog
        open={securityOpen}
        mode="change"
        onClose={() => setSecurityOpen(false)}
        onVerified={() => undefined}
      />
    </main>
  );
}
