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
} from "./fx-rates.ts";

export type CategorySpendGroup = {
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
    let amount: bigint;
    let converted = false;
    if (g.currency === target) {
      amount = g.minor;
    } else {
      const r = resolveFxRate(table, g.currency, target, g.month);
      if (r === null) {
        unconvertedCount += g.count;
        continue;
      }
      amount = convertMinor(g.minor, r);
      converted = true;
      if (!used.has(fxUsedKey(r))) used.set(fxUsedKey(r), fxUsedEntry(r));
    }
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
