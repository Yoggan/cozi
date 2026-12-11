import { v } from "convex/values";

import { internalAction } from "./_generated/server";

const SUBJECT = "Seguridad en tu cuenta de Cozi";

function emailBody(kind: "account_linked" | "account_removed", masked: string): string {
  if (kind === "account_linked") {
    return [
      `Se vinculó la cuenta ${masked} a tu perfil de Cozi.`,
      "Si fuiste tú, no necesitas hacer nada.",
      'Si no fuiste tú, abre Cozi, entra a Avisos de seguridad y toca "No fui yo". Quitaremos la cuenta y cerraremos tus otras sesiones.',
      "Si tienes dudas, responde a este correo.",
    ].join("\n\n");
  }

  return [
    `Quitamos la cuenta ${masked} porque se vinculó desde otro perfil. Agrega otra para seguir recibiendo.`,
    'Si no reconoces este cambio, abre Cozi y toca "No lo reconozco" en Avisos de seguridad. Bloquearemos esa CLABE y abriremos un caso con soporte.',
    "Si tienes dudas, responde a este correo.",
  ].join("\n\n");
}

/**
 * Aviso por correo de un cambio de cuenta bancaria. Si Resend no está configurado, el
 * aviso se omite: el push y el aviso en la app ya se encolaron y no se cae la acción.
 */
export const deliver = internalAction({
  args: {
    email: v.string(),
    kind: v.union(v.literal("account_linked"), v.literal("account_removed")),
    masked: v.string(),
  },
  handler: async (_ctx, args) => {
    const apiKey = process.env.RESEND_API_KEY?.trim();

    const from =
      process.env.PASSWORD_RESET_EMAIL_FROM?.trim() || process.env.WAITLIST_EMAIL_FROM?.trim();

    if (!apiKey) {
      return { delivered: false, reason: "not_configured" as const };
    }

    if (!from) {
      console.warn("Sin remitente configurado para el aviso de seguridad por correo");

      return { delivered: false, reason: "not_configured" as const };
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [args.email],
        subject: SUBJECT,
        text: emailBody(args.kind, args.masked),
      }),
    });

    if (!response.ok) {
      // Sin datos del destinatario ni de la cuenta en el log.
      console.error("No se pudo enviar el aviso de seguridad por correo", {
        status: response.status,
      });

      return { delivered: false, reason: "provider_error" as const };
    }

    return { delivered: true as const };
  },
});
