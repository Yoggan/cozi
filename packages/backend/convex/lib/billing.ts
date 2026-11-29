import { businessCalendar } from "./businessDay";

/**
 * "Cozi negocios": MXN 1 por pedido pagado al mes después de los primeros 30,
 * con tope de MXN 199 al mes, IVA incluido. P2P nunca se cuenta.
 * El mes de facturación corre en `America/Hermosillo` (UTC-7, sin horario de verano).
 */
export const BILLING_TIME_ZONE = "America/Hermosillo";
export const BILLING_FREE_ORDERS = 30;
export const BILLING_UNIT_AMOUNT_CENTS = 100;
export const BILLING_CAP_CENTS = 19_900;
export const BILLING_IVA_RATE = 0.16;

/** Días de gracia después de emitir la factura antes de marcarla vencida. */
export const INVOICE_DUE_DAYS = 10;

/**
 * Tope de pedidos que se leen para medir un mes. Con 229 pedidos ya se alcanza el
 * monto máximo, así que el dinero nunca depende de contar más; solo el conteo
 * mostrado en el panel puede quedar recortado en negocios muy grandes.
 */
export const BILLING_COUNT_LIMIT = 500;

const calendar = businessCalendar(BILLING_TIME_ZONE);

export interface BillingPeriod {
  key: string;
  start: number;
  end: number;
}

function isMonthKey(month: string): boolean {
  return /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month);
}

function shiftMonth(month: string, months: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const zeroBased = year * 12 + (monthNumber - 1) + months;
  const nextYear = Math.floor(zeroBased / 12);
  const nextMonth = (zeroBased % 12) + 1;

  return `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
}

/** Periodo de facturación de un mes (`YYYY-MM`) con sus límites en hora de Hermosillo. */
export function billingPeriodForMonth(month: string): BillingPeriod {
  if (!isMonthKey(month)) {
    throw new Error(`Mes de facturación inválido: ${month}`);
  }

  return {
    key: month,
    start: calendar.bounds(`${month}-01`).start,
    end: calendar.bounds(`${shiftMonth(month, 1)}-01`).start,
  };
}

/** Periodo que contiene un instante dado. */
export function billingPeriodAt(timestamp: number): BillingPeriod {
  return billingPeriodForMonth(calendar.dayAt(timestamp).slice(0, 7));
}

/** Mes anterior completo: es el que se factura en atraso el día 1. */
export function previousBillingPeriod(timestamp: number): BillingPeriod {
  return billingPeriodForMonth(shiftMonth(calendar.dayAt(timestamp).slice(0, 7), -1));
}

export function billableOrderCount(paidOrderCount: number): number {
  return Math.max(0, paidOrderCount - BILLING_FREE_ORDERS);
}

/** `min((pedidos - 30) × $1, $199)`, IVA incluido. */
export function invoiceAmountCents(paidOrderCount: number): number {
  return Math.min(
    billableOrderCount(paidOrderCount) * BILLING_UNIT_AMOUNT_CENTS,
    BILLING_CAP_CENTS,
  );
}

export interface IvaBreakdown {
  subtotalCents: number;
  ivaCents: number;
}

/** El IVA ya viene incluido en el monto: se desglosa para la factura. */
export function splitIva(amountCents: number): IvaBreakdown {
  const ivaCents = Math.round((amountCents * BILLING_IVA_RATE) / (1 + BILLING_IVA_RATE));

  return { subtotalCents: amountCents - ivaCents, ivaCents };
}

export function invoiceNumber(periodKey: string, suffix: string): string {
  return `CN-${periodKey.replace("-", "")}-${suffix.slice(-6).toUpperCase()}`;
}
