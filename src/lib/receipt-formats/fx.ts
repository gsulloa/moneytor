// Tipo de cambio implícito de un enlace ticket ↔ movimiento en otra moneda (docs/receipts.md §6).
// Puro; sin float para el cálculo: enteros escalados × 10^6.
import { displayExponent } from "../money.ts";

export const RECEIPT_FX_RATE_SCALE = 1_000_000;

function pow10(k: number): bigint {
  let r = BigInt(1);
  const ten = BigInt(10);
  for (let i = 0; i < k; i++) r *= ten;
  return r;
}

/**
 * Unidades mayores de la moneda del movimiento por 1 unidad mayor de la del ticket, × 10^6,
 * redondeo half-up. null si algún monto no es entero positivo o el resultado no es seguro.
 */
export function implicitRateMicro(p: {
  txMinor: number;
  txCurrency: string;
  receiptMinor: number;
  receiptCurrency: string;
}): number | null {
  if (!Number.isInteger(p.txMinor) || !Number.isInteger(p.receiptMinor)) return null;
  if (p.txMinor <= 0 || p.receiptMinor <= 0) return null;
  const eT = displayExponent(p.txCurrency);
  const eR = displayExponent(p.receiptCurrency);
  const num = BigInt(p.txMinor) * pow10(eR + 6);
  const den = BigInt(p.receiptMinor) * pow10(eT);
  const two = BigInt(2);
  const q = (two * num + den) / (two * den);
  if (q > BigInt(Number.MAX_SAFE_INTEGER) || q <= BigInt(0)) return null;
  return Number(q);
}

let numberFmt: Intl.NumberFormat | undefined;

function currencySymbol(code: string): string {
  try {
    const part = new Intl.NumberFormat("es-CL", {
      style: "currency",
      currency: code,
      currencyDisplay: "narrowSymbol",
    })
      .formatToParts(1)
      .find((x) => x.type === "currency");
    return part?.value ?? code;
  } catch {
    return code;
  }
}

/** "1 € = 1.120 CLP" */
export function formatFxRate(rateMicro: number, from: string, to: string): string {
  numberFmt ??= new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 });
  const int = Math.floor(rateMicro / RECEIPT_FX_RATE_SCALE);
  const frac = String(rateMicro % RECEIPT_FX_RATE_SCALE).padStart(6, "0");
  const num = numberFmt.format(`${int}.${frac}` as `${number}`);
  return `1 ${currencySymbol(from)} = ${num} ${to}`;
}

/** "1 € = 1.120 CLP el 05-01-2026" */
export function formatFxRateOn(
  rateMicro: number,
  from: string,
  to: string,
  isoDate: string,
): string {
  const [y, m, d] = isoDate.split("-");
  return `${formatFxRate(rateMicro, from, to)} el ${d}-${m}-${y}`;
}
