// Tasas de respaldo fijas para presupuestos multimoneda. Tabla MANUAL: actualizar a mano
// (tasa, fuente y FX_FALLBACK_AS_OF) cuando se desactualice. Ver docs/architecture.md.
// Tasas de respaldo obtenidas el 2026-11-13.
// Puro (lo corre node --test). Sin literales BigInt (target ES2017): usar BigInt(n).
export const FX_FALLBACK_AS_OF = "2026-11-13";
export const FX_FALLBACK = {
  "USD/CLP": { rate: "992.48", source: "Dólar observado Banco Central de Chile, 13-11-2026" },
  "EUR/CLP": { rate: "1099.25", source: "Apertura EUR/CLP (Infobae), 13-11-2026" },
} as const satisfies Record<string, { rate: string; source: string }>;

const MICRO = BigInt(1_000_000);

/** Decimal no negativo con punto ("1120.5") → micro-unidades (1120500000). */
export function parseMajorMicro(s: string): bigint {
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`Suma de tasa inválida: ${s}`);
  const [int, frac = ""] = s.split(".");
  return BigInt(int) * MICRO + BigInt(frac.padEnd(6, "0"));
}

/** CLP por 1 unidad mayor de `x`, en micro; null si no hay respaldo. */
function clpPerUnitMicro(x: string): bigint | null {
  if (x === "CLP") return MICRO;
  const entry = (FX_FALLBACK as Record<string, { rate: string } | undefined>)[`${x}/CLP`];
  return entry ? parseMajorMicro(entry.rate) : null;
}

/** Sumas equivalentes (micro-unidades mayores) para convertir `from`→`to` con el respaldo fijo, o null. */
export function fallbackFxSums(
  from: string,
  to: string,
): { fromMicro: bigint; toMicro: bigint } | null {
  if (from === to) return null;
  const cFrom = clpPerUnitMicro(from);
  const cTo = clpPerUnitMicro(to);
  if (cFrom === null || cTo === null) return null;
  return { fromMicro: cTo, toMicro: cFrom };
}
