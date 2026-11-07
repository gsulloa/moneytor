// Helpers puros del dashboard. Solo `import type` (lo corre `node --test`).
// Sin literales BigInt (target ES2017): usar BigInt(n).
import type { AccountListItem, AccountTypeValue } from "./accounts";
import type { CurrencyCode } from "./money";

export const DASHBOARD_TOP_CATEGORIES = 5;
export const DASHBOARD_RECENT_LIMIT = 5;
export const DASHBOARD_BUDGETS_LIMIT = 5;

export type BalanceAccount = {
  id: string;
  name: string;
  type: AccountTypeValue;
  balanceMinor: number;
};
export type CurrencyBalances = {
  currency: CurrencyCode;
  totalMinor: bigint;
  accounts: BalanceAccount[];
};

/** Fila de `periodSummaryQuery` ya validada (moneda conocida). */
export type PeriodSummaryRow = {
  currency: CurrencyCode;
  type: "income" | "expense";
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
  amountMinor: number; // suma de esa (moneda, tipo, categoría)
  typeTotalMinor: number; // suma de esa (moneda, tipo), calculada en SQL
};
export type CategoryExpense = {
  categoryId: string | null;
  name: string; // categoryName ?? "Sin categoría"
  color: string | null;
  icon: string | null;
  amountMinor: number;
  percent: number; // % entero del gasto total de la moneda
};
export type CurrencySummary = {
  currency: CurrencyCode;
  incomeMinor: bigint;
  expenseMinor: bigint;
  netMinor: bigint; // income - expense
  topExpenses: CategoryExpense[]; // máx. topN
  otherExpenses: { count: number; amountMinor: bigint; percent: number } | null;
};

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** floor(part*100/total) con BigInt; 0 si total <= 0. */
export function sharePercent(part: bigint, total: bigint): number {
  if (total <= ZERO) return 0;
  return Number((part * HUNDRED) / total);
}

/** Agrupa cuentas ACTIVAS por moneda (código asc), total con BigInt; respeta el orden de entrada. */
export function groupBalancesByCurrency(accounts: AccountListItem[]): CurrencyBalances[] {
  const byCurrency = new Map<CurrencyCode, CurrencyBalances>();
  for (const a of accounts) {
    if (a.archived) continue;
    let group = byCurrency.get(a.currency);
    if (!group) {
      group = { currency: a.currency, totalMinor: ZERO, accounts: [] };
      byCurrency.set(a.currency, group);
    }
    group.accounts.push({ id: a.id, name: a.name, type: a.type, balanceMinor: a.balanceMinor });
    group.totalMinor += BigInt(a.balanceMinor);
  }
  return [...byCurrency.values()].sort((a, b) => cmp(a.currency, b.currency));
}

/**
 * Agrupa filas por moneda (código asc). income/expense = typeTotalMinor de la primera fila de ese
 * tipo (0n si no hay); net = income - expense. Gastos ordenados por amountMinor desc, nombre asc
 * (no depender del orden SQL); top `topN` + resto en `otherExpenses` (null si no hay resto).
 */
export function buildPeriodSummary(
  rows: PeriodSummaryRow[],
  topN: number = DASHBOARD_TOP_CATEGORIES,
): CurrencySummary[] {
  const byCurrency = new Map<CurrencyCode, PeriodSummaryRow[]>();
  for (const r of rows) {
    const list = byCurrency.get(r.currency);
    if (list) list.push(r);
    else byCurrency.set(r.currency, [r]);
  }
  const result: CurrencySummary[] = [];
  for (const [currency, list] of byCurrency) {
    const incomeRow = list.find((r) => r.type === "income");
    const expenseRows = list.filter((r) => r.type === "expense");
    const incomeMinor = incomeRow ? BigInt(incomeRow.typeTotalMinor) : ZERO;
    const expenseMinor = expenseRows[0] ? BigInt(expenseRows[0].typeTotalMinor) : ZERO;
    const expenses: CategoryExpense[] = expenseRows
      .map((r) => ({
        categoryId: r.categoryId,
        name: r.categoryName ?? "Sin categoría",
        color: r.categoryColor,
        icon: r.categoryIcon,
        amountMinor: r.amountMinor,
        percent: sharePercent(BigInt(r.amountMinor), expenseMinor),
      }))
      .sort(
        (a, b) =>
          b.amountMinor - a.amountMinor || cmp(a.name.toLowerCase(), b.name.toLowerCase()),
      );
    const topExpenses = expenses.slice(0, topN);
    const rest = expenses.slice(topN);
    const otherAmount = rest.reduce((acc, e) => acc + BigInt(e.amountMinor), ZERO);
    result.push({
      currency,
      incomeMinor,
      expenseMinor,
      netMinor: incomeMinor - expenseMinor,
      topExpenses,
      otherExpenses:
        rest.length > 0
          ? {
              count: rest.length,
              amountMinor: otherAmount,
              percent: sharePercent(otherAmount, expenseMinor),
            }
          : null,
    });
  }
  return result.sort((a, b) => cmp(a.currency, b.currency));
}
