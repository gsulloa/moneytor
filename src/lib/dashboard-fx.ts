// Gasto por categoría del dashboard convertido a la moneda elegida (#108). Puro (node --test).
// Sin literales BigInt (target ES2017): usar BigInt(n).
import {
  DASHBOARD_TOP_CATEGORIES,
  buildPeriodSummary,
  type CategoryExpense,
  type CurrencySummary,
  type PeriodSummaryRow,
} from "./dashboard.ts";
import {
  convertMinor,
  fxUsedEntry,
  fxUsedKey,
  resolveFxRate,
  sortFxUsed,
  toSafeNumber,
  type FxTable,
  type FxUsed,
  type PickedFxRate,
} from "./fx-rates.ts";

export type CategorySpendGroup = {
  type: "income" | "expense";
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
  currency: string; // moneda de la cuenta
  month: string; // "YYYY-MM" de occurred_at
  minor: bigint;
  count: number; // nº de movimientos del grupo
};

export type ConvertedExpenseView = Pick<
  CurrencySummary,
  "currency" | "expenseMinor" | "expenses" | "topExpenses" | "otherExpenses"
> & { fxUsed: FxUsed[]; unconvertedCount: number };

type Entry = {
  meta: CategorySpendGroup;
  total: bigint;
  approximate: boolean;
  originals: Map<string, bigint>;
};

function convertGroupMinor(
  target: string,
  g: CategorySpendGroup,
  table: FxTable,
): { amount: bigint; rate: PickedFxRate | null } | null {
  if (g.currency === target) return { amount: g.minor, rate: null };
  const r = resolveFxRate(table, g.currency, target, g.month);
  if (r === null) return null;
  return { amount: convertMinor(g.minor, r), rate: r };
}

export function summarizeCategorySpend(
  target: string,
  groups: CategorySpendGroup[],
  table: FxTable,
  topN: number = DASHBOARD_TOP_CATEGORIES,
): ConvertedExpenseView {
  const ZERO = BigInt(0);
  const byCat = new Map<string, Entry>();
  const used = new Map<string, FxUsed>();
  let unconvertedCount = 0;
  for (const g of groups) {
    if (g.type !== "expense") continue;
    const c = convertGroupMinor(target, g, table);
    if (c === null) {
      unconvertedCount += g.count;
      continue;
    }
    const amount = c.amount;
    const converted = c.rate !== null;
    if (c.rate !== null && !used.has(fxUsedKey(c.rate))) used.set(fxUsedKey(c.rate), fxUsedEntry(c.rate));
    const key = g.categoryId ?? "none";
    let entry = byCat.get(key);
    if (!entry) {
      entry = { meta: g, total: ZERO, approximate: false, originals: new Map() };
      byCat.set(key, entry);
    }
    entry.total += amount;
    if (converted) entry.approximate = true;
    entry.originals.set(g.currency, (entry.originals.get(g.currency) ?? ZERO) + g.minor);
  }
  const entries = [...byCat.values()].filter((e) => e.total > ZERO);
  const fxUsed = sortFxUsed([...used.values()]);
  let grand = ZERO;
  for (const e of entries) grand += e.total;
  if (entries.length === 0) {
    return {
      currency: target,
      expenseMinor: ZERO,
      expenses: [],
      topExpenses: [],
      otherExpenses: null,
      fxUsed,
      unconvertedCount,
    };
  }
  const rows: PeriodSummaryRow[] = entries.map((e) => ({
    currency: target,
    type: "expense",
    categoryId: e.meta.categoryId,
    categoryName: e.meta.categoryName,
    categoryColor: e.meta.categoryColor,
    categoryIcon: e.meta.categoryIcon,
    amountMinor: toSafeNumber(e.total),
    typeTotalMinor: toSafeNumber(grand),
  }));
  const s = buildPeriodSummary(rows, topN)[0];
  const byKey = new Map(entries.map((e) => [e.meta.categoryId ?? "none", e]));
  const decorate = (c: CategoryExpense): CategoryExpense => {
    const e = byKey.get(c.categoryId ?? "none");
    if (!e || !e.approximate) return { ...c, approximate: false };
    const originals = [...e.originals.entries()]
      .sort(([a], [b]) => (a === target ? -1 : b === target ? 1 : a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, minor]) => ({ currency, minor: toSafeNumber(minor) }));
    return { ...c, approximate: true, originals };
  };
  return {
    currency: target,
    expenseMinor: s.expenseMinor,
    expenses: s.expenses.map(decorate),
    topExpenses: s.topExpenses.map(decorate),
    otherExpenses: s.otherExpenses,
    fxUsed,
    unconvertedCount,
  };
}

export type ConvertedPeriodTotals = {
  currency: string;
  incomeMinor: bigint;
  expenseMinor: bigint;
  fxUsed: FxUsed[];
  unconvertedCount: number; // movimientos (ingreso o gasto) sin tasa
};

/** Ingresos y gastos del periodo convertidos a `target` con las mismas reglas que la dona. */
export function summarizePeriodTotals(
  target: string,
  groups: CategorySpendGroup[],
  table: FxTable,
): ConvertedPeriodTotals {
  let incomeMinor = BigInt(0);
  let expenseMinor = BigInt(0);
  let unconvertedCount = 0;
  const used = new Map<string, FxUsed>();
  for (const g of groups) {
    const c = convertGroupMinor(target, g, table);
    if (c === null) {
      unconvertedCount += g.count;
      continue;
    }
    if (g.type === "income") incomeMinor += c.amount;
    else expenseMinor += c.amount;
    if (c.rate !== null && !used.has(fxUsedKey(c.rate))) used.set(fxUsedKey(c.rate), fxUsedEntry(c.rate));
  }
  return { currency: target, incomeMinor, expenseMinor, fxUsed: sortFxUsed([...used.values()]), unconvertedCount };
}

export function formatUnconvertedMovements(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? "1 movimiento sin tasa" : `${n} movimientos sin tasa`;
}
