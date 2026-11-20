// Helpers puros del dashboard. Solo `import type` (lo corre `node --test`).
// Sin literales BigInt (target ES2017): usar BigInt(n).
import type { AccountListItem, AccountTypeValue } from "./accounts";
import type { AccountReconciliation } from "./balance-reconciliation";
import type { CategoryOption } from "./transactions";

export const DASHBOARD_TOP_CATEGORIES = 5;
export const DASHBOARD_RECENT_LIMIT = 5;
export const DASHBOARD_BUDGETS_LIMIT = 5;
/** Segmentos con nombre de la dona (el resto va en "Otras"). */
export const DASHBOARD_DONUT_TOP = 5;
/** Íconos de categoría alrededor de la dona. */
export const DASHBOARD_RING_SLOTS = 12;

export type BalanceAccount = {
  id: string;
  name: string;
  type: AccountTypeValue;
  balanceMinor: number;
  reconciliation: AccountReconciliation | null;
};
export type CurrencyBalances = {
  currency: string;
  totalMinor: bigint;
  accounts: BalanceAccount[];
};

/** Fila del agregado; la moneda puede no estar en CURRENCY_CODES. */
export type PeriodSummaryRow = {
  currency: string;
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
  approximate?: boolean; // incluye montos convertidos desde otra moneda
  originals?: { currency: string; minor: number }[]; // montos incluidos, por moneda original
};
export type CurrencySummary = {
  currency: string;
  incomeMinor: bigint;
  expenseMinor: bigint;
  netMinor: bigint; // income - expense
  expenses: CategoryExpense[]; // TODAS, ordenadas igual que topExpenses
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
  const byCurrency = new Map<string, CurrencyBalances>();
  for (const a of accounts) {
    if (a.archived) continue;
    let group = byCurrency.get(a.currency);
    if (!group) {
      group = { currency: a.currency, totalMinor: ZERO, accounts: [] };
      byCurrency.set(a.currency, group);
    }
    group.accounts.push({ id: a.id, name: a.name, type: a.type,
      balanceMinor: a.balanceMinor,
      reconciliation: a.reconciliation ?? null,
    });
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
  const byCurrency = new Map<string, PeriodSummaryRow[]>();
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
      expenses,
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

export type DonutSegment = {
  key: string;
  name: string;
  color: string | null;
  isOther: boolean;
  amountMinor: number;
  percent: number; // % entero del gasto total (igual que la lista)
  approximate: boolean; // incluye montos convertidos desde otra moneda
};

/** Clave del segmento de la dona al que pertenece una fila de la lista; null si no hay segmentos. */
export function donutSegmentKey(categoryId: string | null, segments: DonutSegment[]): string | null {
  const key = categoryId ?? "none";
  if (segments.some((s) => !s.isOther && s.key === key)) return key;
  return segments.some((s) => s.isOther) ? "other" : null;
}

/**
 * Segmentos de la dona: top DASHBOARD_DONUT_TOP de `summary.topExpenses` + "Otras" si hay
 * `otherExpenses`. [] si no hay resumen o no hay gasto.
 */
export function buildDonutSegments(
  summary:
    | Pick<CurrencySummary, "expenseMinor" | "expenses" | "topExpenses" | "otherExpenses">
    | undefined,
): DonutSegment[] {
  if (!summary || summary.expenseMinor <= ZERO) return [];
  const segments: DonutSegment[] = summary.topExpenses.slice(0, DASHBOARD_DONUT_TOP).map((e) => ({
    key: e.categoryId ?? "none",
    name: e.name,
    color: e.color,
    isOther: false,
    amountMinor: e.amountMinor,
    percent: e.percent,
    approximate: e.approximate === true,
  }));
  if (summary.otherExpenses) {
    segments.push({
      key: "other",
      name: "Otras",
      color: null,
      isOther: true,
      amountMinor: Number(summary.otherExpenses.amountMinor),
      percent: summary.otherExpenses.percent,
      approximate: summary.expenses
        .slice(summary.topExpenses.length)
        .some((e) => e.approximate === true),
    });
  }
  return segments;
}

/**
 * Íconos alrededor de la dona: categorías de gasto activas por gasto del periodo desc y luego
 * nombre (es). Si son más de DASHBOARD_RING_SLOTS: las primeras (slots - 1) y `overflow`.
 */
export function orderRingCategories(
  categories: CategoryOption[],
  expenses: CategoryExpense[],
): { items: CategoryOption[]; overflow: boolean } {
  const spent = new Map<string, number>();
  for (const e of expenses) {
    if (e.categoryId) spent.set(e.categoryId, e.amountMinor);
  }
  const sorted = categories
    .filter((c) => c.kind === "expense" && !c.archived)
    .sort(
      (a, b) =>
        (spent.get(b.id) ?? 0) - (spent.get(a.id) ?? 0) || a.name.localeCompare(b.name, "es"),
    );
  if (sorted.length > DASHBOARD_RING_SLOTS) {
    return { items: sorted.slice(0, DASHBOARD_RING_SLOTS - 1), overflow: true };
  }
  return { items: sorted, overflow: false };
}

/** Cookie de preferencia (solo la moneda; no es dato de sesión). */
export const DASHBOARD_CURRENCY_COOKIE = "moneytor_dashboard_currency";
export const DASHBOARD_CURRENCY_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Valor de la cookie → código ISO válido (^[A-Z]{3}$) o null. */
export function parseCurrencyCookie(raw: string | undefined | null): string | null {
  return typeof raw === "string" && /^[A-Z]{3}$/.test(raw) ? raw : null;
}

/**
 * Moneda mostrada, por precedencia: URL > cookie (si es de una cuenta activa) > moneda activa
 * con más gasto (heurística de preselección: compara unidades menores, no suma ni convierte) >
 * primera cuenta activa. Empate: código ascendente (el resumen ya viene ordenado).
 */
export function pickDashboardCurrency(input: {
  requested: string | null;
  remembered?: string | null;
  activeCurrencies: string[];
  firstActiveCurrency: string;
  summary: CurrencySummary[];
}): string {
  if (input.requested !== null) return input.requested;
  if (input.remembered != null && input.activeCurrencies.includes(input.remembered)) {
    return input.remembered;
  }
  let best: CurrencySummary | null = null;
  for (const s of input.summary) {
    if (s.expenseMinor <= ZERO) continue;
    if (input.activeCurrencies.length > 0 && !input.activeCurrencies.includes(s.currency)) continue;
    if (!best || s.expenseMinor > best.expenseMinor) best = s;
  }
  return best ? best.currency : input.firstActiveCurrency;
}
