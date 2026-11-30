import { env } from "../_generated/server";

/**
 * Interruptor de cobro de "Cozi negocios". Cozi es gratis mientras crece: hasta
 * que el deployment ponga `COZI_BILLING_ENABLED=true` no se emite ninguna
 * factura, no se cobra a nadie y no se llama a Pey.
 */
export function isBillingEnabled(): boolean {
  return env.COZI_BILLING_ENABLED?.trim().toLowerCase() === "true";
}
