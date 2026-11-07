import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, categories, transactions } from "../db/schema";
import type { BudgetListItem } from "../lib/budgets";
import {
  DASHBOARD_RECENT_LIMIT,
  buildPeriodSummary,
  groupBalancesByCurrency,
  type CurrencyBalances,
  type CurrencySummary,
  type PeriodSummaryRow,
} from "../lib/dashboard";
import { isCurrencyCode } from "../lib/money";
import { periodFor, type PeriodRange } from "../lib/periods";
import type { TransactionListItem } from "../lib/transactions";
import { listAccountsWithBalance } from "./accounts";
import { listBudgetsWithProgress } from "./budgets";
import { listRecentTransactions } from "./transactions";

export function periodSummaryQuery(userId: string, range: PeriodRange) {
  const db = getDb();
  // Ingresos/gastos del periodo por (moneda de la cuenta, tipo, categoría). Transferencias fuera (MT-7).
  const agg = db
    .select({
      currency: accounts.currency,
      type: transactions.type,
      categoryId: transactions.categoryId,
      totalMinor: sql<string>`sum(${transactions.amountMinor})`.as("total_minor"),
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .where(
      and(
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
        gte(transactions.occurredAt, range.start),
        lte(transactions.occurredAt, range.end),
      ),
    )
    .groupBy(accounts.currency, transactions.type, transactions.categoryId)
    .as("agg");

  return db
    .select({
      currency: agg.currency,
      type: agg.type,
      categoryId: agg.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      amountMinor: sql<number>`${agg.totalMinor}::bigint`.mapWith(Number),
      typeTotalMinor: sql<number>`(sum(${agg.totalMinor}) over (partition by ${agg.currency}, ${agg.type}))::bigint`.mapWith(
        Number,
      ),
    })
    .from(agg)
    .leftJoin(categories, and(eq(categories.id, agg.categoryId), eq(categories.userId, userId)))
    .orderBy(
      asc(agg.currency),
      asc(agg.type),
      desc(agg.totalMinor),
      asc(sql`lower(${categories.name})`),
    );
}

export async function getPeriodSummary(
  userId: string,
  range: PeriodRange,
): Promise<CurrencySummary[]> {
  const rows = await periodSummaryQuery(userId, range);
  const valid: PeriodSummaryRow[] = [];
  for (const r of rows) {
    if (!isCurrencyCode(r.currency)) continue; // formatMoney lanzaría
    if (r.type !== "income" && r.type !== "expense") continue; // defensivo; el WHERE ya filtra
    valid.push({ ...r, currency: r.currency, type: r.type });
  }
  return buildPeriodSummary(valid);
}

export type DashboardData = {
  range: PeriodRange; // mes que contiene referenceDate
  hasAnyAccount: boolean; // incluye archivadas
  balances: CurrencyBalances[]; // solo activas
  summary: CurrencySummary[];
  budgets: BudgetListItem[];
  recent: TransactionListItem[];
};

/** Todo el dashboard en 4 consultas en paralelo, todas filtradas por userId. */
export async function getDashboardData(
  userId: string,
  referenceDate: string,
): Promise<DashboardData> {
  const range = periodFor(referenceDate, "monthly");
  const [accountRows, summary, budgets, recent] = await Promise.all([
    listAccountsWithBalance(userId), // Q1
    getPeriodSummary(userId, range), // Q2
    listBudgetsWithProgress(userId, referenceDate), // Q3
    listRecentTransactions(userId, DASHBOARD_RECENT_LIMIT), // Q4
  ]);
  return {
    range,
    hasAnyAccount: accountRows.length > 0,
    balances: groupBalancesByCurrency(accountRows.filter((a) => isCurrencyCode(a.currency))),
    summary,
    budgets,
    recent,
  };
}
