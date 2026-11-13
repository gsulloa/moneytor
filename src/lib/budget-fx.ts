// Conversión de gastos de presupuestos con el promedio mensual de tasas propias. Puro (lo corre node --test).
// Sin literales BigInt (target ES2017): usar BigInt(n).
import { displayExponent } from "./money.ts";
import { FX_FALLBACK_AS_OF, fallbackFxSums, parseMajorMicro } from "./fx-fallback.ts";

export { parseMajorMicro };

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const TEN = BigInt(10);
const MICRO = BigInt(1_000_000);

/** Fila de SQL: sumas de un par ORIENTADO en un mes, en unidades mayores, texto con ≤ 6 decimales. */
export type FxMonthRow = {
  from: string;
  to: string;
  month: string;
  fromMajor: string;
  toMajor: string;
};

/** Sumas acumuladas del par no ordenado (a < b alfabéticamente) en un mes, en micro-unidades mayores. */
type PairMonthSums = { aMicro: bigint; bMicro: bigint };
export type FxTable = Map<string /* `${a}|${b}` */, Map<string /* YYYY-MM */, PairMonthSums>>;

export type FxSource = "month" | "previous_month" | "fallback";

export type PickedFxRate = {
  from: string;
  to: string;
  month: string | null; // mes cuyos datos se usaron (null en el respaldo fijo)
  source: FxSource;
  fromMicro: bigint; // Σ de la moneda `from` (micro-unidades mayores)
  toMicro: bigint; // Σ de la moneda `to`
};

export type BudgetSpendGroup = { currency: string; month: string; minor: bigint; count: number };

export type BudgetFxUsed = {
  from: string; // moneda del gasto
  to: string; // moneda del presupuesto
  rate: string; // unidades mayores de `to` por 1 de `from`, "1120.000000" (6 decimales, half-up)
  inverseRate: string; // unidades de `from` por 1 de `to`, mismo formato
  month: string | null; // "YYYY-MM" del dato usado (null en el respaldo)
  source: FxSource;
};

export type BudgetSpendSummary = {
  spentMinor: number; // nativo + convertido, en la moneda del presupuesto
  spentNativeMinor: number;
  spentConvertedMinor: number;
  unconvertedCount: number; // nº de gastos (no grupos) sin tasa
  fxUsed: BudgetFxUsed[];
};

function pow10(k: number): bigint {
  let r = ONE;
  for (let i = 0; i < k; i++) r *= TEN;
  return r;
}

export function buildFxTable(rows: FxMonthRow[]): FxTable {
  const table: FxTable = new Map();
  for (const row of rows) {
    if (row.from === row.to) continue;
    const [a, b] = [row.from, row.to].sort();
    const fromMicro = parseMajorMicro(row.fromMajor);
    const toMicro = parseMajorMicro(row.toMajor);
    const key = `${a}|${b}`;
    let months = table.get(key);
    if (!months) {
      months = new Map();
      table.set(key, months);
    }
    const cur = months.get(row.month) ?? { aMicro: ZERO, bMicro: ZERO };
    if (row.from === a) {
      cur.aMicro += fromMicro;
      cur.bMicro += toMicro;
    } else {
      cur.aMicro += toMicro;
      cur.bMicro += fromMicro;
    }
    months.set(row.month, cur);
  }
  return table;
}

/** Solo tasas propias: el mes del gasto o el último mes anterior con datos; null si no hay. */
export function pickFxRate(
  table: FxTable,
  from: string,
  to: string,
  month: string,
): PickedFxRate | null {
  if (from === to) return null;
  const [a] = [from, to].sort();
  const months = table.get([from, to].sort().join("|"));
  if (!months) return null;
  let best: string | null = null;
  for (const [m, s] of months) {
    if (m > month || s.aMicro <= ZERO || s.bMicro <= ZERO) continue;
    if (best === null || m > best) best = m;
  }
  if (best === null) return null;
  const s = months.get(best)!;
  const fromIsA = from === a;
  return {
    from,
    to,
    month: best,
    source: best === month ? "month" : "previous_month",
    fromMicro: fromIsA ? s.aMicro : s.bMicro,
    toMicro: fromIsA ? s.bMicro : s.aMicro,
  };
}

export function pickFallbackRate(from: string, to: string): PickedFxRate | null {
  const sums = fallbackFxSums(from, to);
  return sums ? { from, to, month: null, source: "fallback", ...sums } : null;
}

/** Half-up (montos ≥ 0). */
export function convertMinor(amountMinor: bigint, rate: PickedFxRate): bigint {
  const num = amountMinor * rate.toMicro * pow10(displayExponent(rate.to));
  const den = rate.fromMicro * pow10(displayExponent(rate.from));
  return (TWO * num + den) / (TWO * den);
}

function microDecimal(num: bigint, den: bigint): string {
  const q = (TWO * num * MICRO + den) / (TWO * den);
  return `${q / MICRO}.${String(q % MICRO).padStart(6, "0")}`;
}

function toSafeNumber(b: bigint): number {
  if (b > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Monto fuera de rango");
  return Number(b);
}

const SOURCE_ORDER: Record<FxSource, number> = { month: 0, previous_month: 1, fallback: 2 };

export function summarizeBudgetSpend(
  budgetCurrency: string,
  groups: BudgetSpendGroup[],
  table: FxTable,
): BudgetSpendSummary {
  let native = ZERO;
  let converted = ZERO;
  let unconvertedCount = 0;
  const used = new Map<string, BudgetFxUsed>();
  for (const g of groups) {
    if (g.currency === budgetCurrency) {
      native += g.minor;
      continue;
    }
    const r =
      pickFxRate(table, g.currency, budgetCurrency, g.month) ??
      pickFallbackRate(g.currency, budgetCurrency);
    if (!r) {
      unconvertedCount += g.count;
      continue;
    }
    converted += convertMinor(g.minor, r);
    const key = `${r.from}|${r.source}|${r.month ?? ""}`;
    if (!used.has(key)) {
      used.set(key, {
        from: r.from,
        to: r.to,
        rate: microDecimal(r.toMicro, r.fromMicro),
        inverseRate: microDecimal(r.fromMicro, r.toMicro),
        month: r.month,
        source: r.source,
      });
    }
  }
  const fxUsed = [...used.values()].sort(
    (x, y) =>
      x.from.localeCompare(y.from) ||
      SOURCE_ORDER[x.source] - SOURCE_ORDER[y.source] ||
      (x.month ?? "").localeCompare(y.month ?? ""),
  );
  return {
    spentMinor: toSafeNumber(native + converted),
    spentNativeMinor: toSafeNumber(native),
    spentConvertedMinor: toSafeNumber(converted),
    unconvertedCount,
    fxUsed,
  };
}

let monthFmt: Intl.DateTimeFormat | undefined;

/** "2026-10" → "oct 2026". */
export function formatFxMonth(month: string): string {
  monthFmt ??= new Intl.DateTimeFormat("es-CL", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const [y, m] = month.split("-").map(Number);
  return monthFmt.format(new Date(Date.UTC(y, m - 1, 1)));
}

/** "2026-11-13" → "13-11-2026" (sin Date). */
export function formatFallbackDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

const rateFmt0 = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 0 });
const rateFmt4 = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 4 });

function formatRate(x: string): string {
  const fmt = parseMajorMicro(x) >= BigInt(100) * MICRO ? rateFmt0 : rateFmt4;
  return fmt.format(x as `${number}`);
}

export function formatFxUsed(f: BudgetFxUsed): string {
  const text =
    parseMajorMicro(f.rate) >= MICRO
      ? `${f.from}→${f.to} ${formatRate(f.rate)}`
      : `${f.to}→${f.from} ${formatRate(f.inverseRate)}`;
  if (f.source === "fallback")
    return `${text} · respaldo fijo del ${formatFallbackDate(FX_FALLBACK_AS_OF)}`;
  const month = formatFxMonth(f.month ?? "");
  return f.source === "month" ? `${text} · ${month}` : `${text} · último mes con datos: ${month}`;
}

export function formatUnconvertedCount(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? "1 gasto sin tasa" : `${n} gastos sin tasa`;
}
