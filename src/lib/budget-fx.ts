// Conversión de gastos de presupuestos con el promedio mensual de tasas propias. Puro (lo corre node --test).
// Sin literales BigInt (target ES2017): usar BigInt(n).
import {
  convertMinor,
  fxUsedEntry,
  fxUsedKey,
  resolveFxRate,
  sortFxUsed,
  toSafeNumber,
  type FxTable,
  type FxUsed,
} from "./fx-rates.ts";

export {
  buildFxTable,
  pickFxRate,
  pickFallbackRate,
  convertMinor,
  formatFxMonth,
  formatFallbackDate,
  formatFxUsed,
  formatUnconvertedCount,
  parseMajorMicro,
} from "./fx-rates.ts";
export type { FxMonthRow, FxTable, FxSource, PickedFxRate, FxUsed } from "./fx-rates.ts";
export type BudgetFxUsed = FxUsed;

export type BudgetSpendGroup = { currency: string; month: string; minor: bigint; count: number };

export type BudgetSpendSummary = {
  spentMinor: number; // nativo + convertido, en la moneda del presupuesto
  spentNativeMinor: number;
  spentConvertedMinor: number;
  unconvertedCount: number; // nº de gastos (no grupos) sin tasa
  fxUsed: FxUsed[];
};

export function summarizeBudgetSpend(
  budgetCurrency: string,
  groups: BudgetSpendGroup[],
  table: FxTable,
): BudgetSpendSummary {
  const ZERO = BigInt(0);
  let native = ZERO;
  let converted = ZERO;
  let unconvertedCount = 0;
  const used = new Map<string, FxUsed>();
  for (const g of groups) {
    if (g.currency === budgetCurrency) {
      native += g.minor;
      continue;
    }
    const r = resolveFxRate(table, g.currency, budgetCurrency, g.month);
    if (!r) {
      unconvertedCount += g.count;
      continue;
    }
    converted += convertMinor(g.minor, r);
    if (!used.has(fxUsedKey(r))) used.set(fxUsedKey(r), fxUsedEntry(r));
  }
  return {
    spentMinor: toSafeNumber(native + converted),
    spentNativeMinor: toSafeNumber(native),
    spentConvertedMinor: toSafeNumber(converted),
    unconvertedCount,
    fxUsed: sortFxUsed([...used.values()]),
  };
}
