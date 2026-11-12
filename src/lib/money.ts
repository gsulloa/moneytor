// Montos: unidades menores (enteros) + moneda. Puro, sin imports.
// El exponente sale de una tabla fija ISO-4217, no de Intl: define el significado de lo
// almacenado (ver docs/architecture.md).

export const CURRENCIES = {
  CLP: { exponent: 0, label: "Peso chileno" },
  USD: { exponent: 2, label: "Dólar estadounidense" },
  EUR: { exponent: 2, label: "Euro" },
  ARS: { exponent: 2, label: "Peso argentino" },
  BRL: { exponent: 2, label: "Real brasileño" },
  MXN: { exponent: 2, label: "Peso mexicano" },
  PEN: { exponent: 2, label: "Sol peruano" },
  COP: { exponent: 2, label: "Peso colombiano" },
  UYU: { exponent: 2, label: "Peso uruguayo" },
  GBP: { exponent: 2, label: "Libra esterlina" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as [CurrencyCode, ...CurrencyCode[]];
export const DEFAULT_CURRENCY: CurrencyCode = "CLP";

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

/** Exponente ISO-4217 de la moneda (tabla fija; ver docs/architecture.md). Lanza si no está en la tabla. */
export function currencyExponent(currency: CurrencyCode): number {
  if (!isCurrencyCode(currency)) throw new Error(`Moneda no soportada: ${currency}`);
  return CURRENCIES[currency].exponent;
}

export type ParseMoneyResult = { ok: true; minor: number } | { ok: false; error: string };

const INVALID = "Monto inválido. Usa el formato 100.000 o 1.234,56.";

/**
 * Parsea input es-CL a unidades menores sin float.
 *
 * - Espacios en cualquier lugar y un `$` inicial (tras el signo opcional) se ignoran.
 * - Signo: un único `-` al inicio (solo si `allowNegative`). `+` no se acepta.
 * - Coma = separador decimal (una sola). La parte entera puede llevar puntos de miles bien
 *   agrupados: `1.234,56`, `1234,56`, `0,5`.
 * - Sin coma: `^\d{1,3}(\.\d{3})+$` son puntos de miles (`100.000`, `1.234` = 1234).
 * - Sin coma y un solo punto seguido de 1 o 2 dígitos: punto decimal (`1234.56`, `12.5`).
 * - Sin separadores: `^\d+$`.
 * - Más decimales que el exponente de la moneda: error.
 * - `-0` se devuelve como `0`.
 */
export function parseMoneyInput(
  input: string,
  currency: CurrencyCode,
  options?: { allowNegative?: boolean },
): ParseMoneyResult {
  const allowNegative = options?.allowNegative ?? false;
  let s = input.replace(/\s+/g, "");
  if (s === "") return { ok: false, error: "Ingresa un monto." };

  const negative = s.startsWith("-");
  if (negative) s = s.slice(1);
  if (negative && !allowNegative) return { ok: false, error: "El monto no puede ser negativo." };
  if (s.startsWith("$")) s = s.slice(1);

  let intPart: string;
  let fracPart = "";
  if (s.includes(",")) {
    const m = /^(\d+|\d{1,3}(?:\.\d{3})+),(\d+)$/.exec(s);
    if (!m) return { ok: false, error: INVALID };
    intPart = m[1].replace(/\./g, "");
    fracPart = m[2];
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
    intPart = s.replace(/\./g, "");
  } else {
    const dec = /^(\d+)\.(\d{1,2})$/.exec(s);
    if (dec) {
      intPart = dec[1];
      fracPart = dec[2];
    } else if (/^\d+$/.test(s)) {
      intPart = s;
    } else {
      return { ok: false, error: INVALID };
    }
  }

  const exp = currencyExponent(currency);
  if (fracPart.length > exp) {
    return {
      ok: false,
      error: exp === 0 ? `${currency} no admite decimales.` : `${currency} admite hasta ${exp} decimales.`,
    };
  }

  const abs = BigInt(intPart + fracPart.padEnd(exp, "0"));
  if (abs > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: "Monto demasiado grande." };

  const minor = Number(abs);
  if (minor === 0) return { ok: true, minor: 0 };
  return { ok: true, minor: negative ? -minor : minor };
}

function toBigInt(minor: number | bigint): bigint {
  if (typeof minor === "number" && !Number.isSafeInteger(minor)) {
    throw new Error("Monto fuera de rango");
  }
  return BigInt(minor);
}

const intlExponents = new Map<string, number>();
/**
 * Exponente para MOSTRAR un monto. Tabla ISO si la moneda está soportada; si no (p. ej. una
 * moneda insertada a mano en la DB), el que use Intl para ese código; si Intl no lo acepta, 2.
 * Nunca lanza. Para PARSEAR se sigue usando `currencyExponent` (solo monedas soportadas).
 */
export function displayExponent(currency: string): number {
  if (isCurrencyCode(currency)) return CURRENCIES[currency].exponent;
  let exp = intlExponents.get(currency);
  if (exp === undefined) {
    try {
      exp =
        new Intl.NumberFormat("es-CL", { style: "currency", currency }).resolvedOptions()
          .maximumFractionDigits ?? 2;
    } catch {
      exp = 2;
    }
    intlExponents.set(currency, exp);
  }
  return exp;
}

/** Arma "[-]ent<sep>dec" a partir de unidades menores, sin miles. */
function decimalString(minor: number | bigint, exp: number, sep: string): string {
  const big = toBigInt(minor);
  const neg = big < BigInt(0);
  const abs = neg ? -big : big;
  const s = abs.toString().padStart(exp + 1, "0");
  const decimal = exp ? s.slice(0, -exp) + sep + s.slice(-exp) : s;
  return (neg ? "-" : "") + decimal;
}

const formatters = new Map<string, Intl.NumberFormat | null>();
const plainFormatters = new Map<number, Intl.NumberFormat>();

function plainFormatter(exp: number): Intl.NumberFormat {
  let fmt = plainFormatters.get(exp);
  if (!fmt) {
    fmt = new Intl.NumberFormat("es-CL", { minimumFractionDigits: exp, maximumFractionDigits: exp });
    plainFormatters.set(exp, fmt);
  }
  return fmt;
}

/**
 * Formatea unidades menores con Intl es-CL, p. ej. formatMoney(100000, "CLP") === "$100.000".
 * Acepta cualquier código y no lanza por la moneda: si Intl no lo acepta, "<número> <código>".
 */
export function formatMoney(minor: number | bigint, currency: string): string {
  const exp = displayExponent(currency);
  const value = decimalString(minor, exp, ".") as `${number}`;
  let fmt = formatters.get(currency);
  if (fmt === undefined) {
    try {
      fmt = new Intl.NumberFormat("es-CL", {
        style: "currency",
        currency,
        minimumFractionDigits: exp,
        maximumFractionDigits: exp,
      });
    } catch {
      fmt = null; // código que Intl no acepta
    }
    formatters.set(currency, fmt);
  }
  if (fmt) return fmt.format(value);
  return `${plainFormatter(exp).format(value)} ${currency}`;
}

/** "+$1.800" si > 0, "−$500" (U+2212) si < 0, "$0" si 0. Acepta number o bigint. */
export function formatSignedMoney(minor: number | bigint, currency: string): string {
  const big = toBigInt(minor);
  if (big === BigInt(0)) return formatMoney(big, currency);
  if (big > BigInt(0)) return `+${formatMoney(big, currency)}`;
  return `−${formatMoney(-big, currency)}`;
}

/**
 * Valor para precargar un input editable: sin miles, coma decimal. 123456 USD → "1234,56"; -5 CLP → "-5".
 * Acepta cualquier código (ver displayExponent).
 */
export function formatMinorForInput(minor: number, currency: string): string {
  return decimalString(minor, displayExponent(currency), ",");
}

/** Monto para máquinas (CSV): punto decimal, sin miles, "-" si negativo. 123456 USD → "1234.56"; -5 CLP → "-5". */
export function formatMinorPlain(minor: number | bigint, currency: string): string {
  return decimalString(minor, displayExponent(currency), ".");
}
