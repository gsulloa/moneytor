// Importe con signo (número de hoja de cálculo) → unidades menores, sin errores de float.
import { currencyExponent } from "../money.ts";
import type { CurrencyCode } from "../money.ts";

export type SignedAmountResult = { ok: true; minor: number } | { ok: false; error: string };

/** Acepta 0 y negativos: quien llama decide. */
export function signedAmountToMinor(value: unknown, currency: CurrencyCode): SignedAmountResult {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: "Importe no numérico." };
  }
  const exp = currencyExponent(currency);
  const fixed = value.toFixed(exp);
  if (!/^-?\d+(\.\d+)?$/.test(fixed)) return { ok: false, error: "Importe fuera de rango." };
  if (Math.abs(Number(fixed) - value) > 1e-6) {
    return {
      ok: false,
      error:
        exp === 0
          ? "Importe con decimales en una moneda sin decimales."
          : `Importe con más de ${exp} decimales.`,
    };
  }
  const big = BigInt(fixed.replace(".", ""));
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (big > max || big < -max) return { ok: false, error: "Importe fuera de rango." };
  const minor = Number(big);
  return { ok: true, minor: minor === 0 ? 0 : minor };
}
