import { ConvexError } from "convex/values";

import { isMockMode } from "../pey/client";

/** Microcobro de $0.01 MXN que comprueba que la CLABE es de quien la vincula. */
export const OWNERSHIP_CHECK_AMOUNT_CENTS = 1;

const CLABE_DIGITS = 18;

// Solo para pruebas y desarrollo: nunca se usa con Pey en vivo.
const TEST_FINGERPRINT_SECRET = "cozi_dev_clabe_fingerprint_secret";

export function normalizeClabe(value: string): string {
  return value.replaceAll(/\D/g, "");
}

export function isCompleteClabe(value: string): boolean {
  return new RegExp(`^\\d{${CLABE_DIGITS}}$`).test(normalizeClabe(value));
}

/** Máscara segura para mostrar: nunca expone más de los últimos 4 dígitos. */
export function maskClabe(value: string): string {
  return `•••• ${normalizeClabe(value).slice(-4)}`;
}

/**
 * Quita cualquier CLABE en claro (18 dígitos) de un mensaje del proveedor antes de
 * guardarlo o mostrarlo. El mensaje de error de Pey puede traerla.
 */
export function redactClabeSequences(value: string): string {
  return value.replaceAll(/(?<!\d)\d{18}(?!\d)/g, "••••");
}

/**
 * Comparación de titularidad: la CLABE real del pagador que manda Pey contra la CLABE
 * registrada de la cuenta. Cualquier diferencia (o una CLABE incompleta) no coincide.
 */
export function clabeMatches(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean {
  const left = expected ? normalizeClabe(expected) : "";
  const right = actual ? normalizeClabe(actual) : "";

  return (
    new RegExp(`^\\d{${CLABE_DIGITS}}$`).test(left) &&
    left.length === right.length &&
    left === right
  );
}

function readFingerprintSecret(): string {
  const secret = process.env.CLABE_FINGERPRINT_SECRET?.trim();

  if (secret) {
    return secret;
  }

  if (isMockMode()) {
    return TEST_FINGERPRINT_SECRET;
  }

  throw new ConvexError(
    "Falta configurar CLABE_FINGERPRINT_SECRET; no se puede vincular la cuenta con seguridad",
  );
}

/**
 * Huella HMAC-SHA256 de la CLABE en 18 dígitos. La CLABE completa solo existe en memoria
 * de la acción; en Convex queda únicamente esta huella.
 */
export async function clabeFingerprint(clabe: string, secret?: string): Promise<string> {
  const normalized = normalizeClabe(clabe);

  if (!new RegExp(`^\\d{${CLABE_DIGITS}}$`).test(normalized)) {
    throw new ConvexError("La CLABE debe tener 18 dígitos");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret ?? readFingerprintSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(normalized)),
  );

  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** CoDi pide 10 dígitos nacionales; el perfil guarda E.164 o un número con espacios. */
export function nationalPhone(phone: string | undefined): string | undefined {
  const digits = phone?.replaceAll(/\D/g, "").slice(-10) ?? "";

  return /^\d{10}$/.test(digits) ? digits : undefined;
}
