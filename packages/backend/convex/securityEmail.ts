import { v } from "convex/values";

import { env, internalAction } from "./_generated/server";

export const phoneChanged = internalAction({
  args: { email: v.string(), maskedPhone: v.string() },
  handler: async (_ctx, { email, maskedPhone }) => {
    const apiKey = env.RESEND_API_KEY?.trim();
    const from = env.PASSWORD_RESET_EMAIL_FROM?.trim();

    if (!apiKey || !from) {
      return { delivered: false, reason: "disabled" as const };
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Cambiaste tu teléfono de seguridad en Cozi",
        text: [
          `Tu teléfono de seguridad ahora es ${maskedPhone}.`,
          "Los códigos para vincular o cambiar tu cuenta bancaria llegan a ese número.",
          "Si no fuiste tú, responde a este correo o escribe a soporte de inmediato.",
        ].join("\n\n"),
      }),
    });

    if (!response.ok) {
      throw new Error(`Security phone email delivery failed (HTTP ${response.status})`);
    }

    return { delivered: true as const };
  },
});
