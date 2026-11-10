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
import type { AccountListItem } from "../lib/accounts";
import type { CategoryKindValue } from "../lib/categories";
import type { PeriodRange } from "../lib/periods";
import type { CategoryOption, TransactionListItem } from "../lib/transactions";
import { listAccountsWithBalance } from "./accounts";
import { listBudgetsWithProgress } from "./budgets";
import { activeCategoriesQuery, listCategories } from "./categories";
import { listRecentTransactions, pendingCountQuery } from "./transactions";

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

function summaryFromRows(rows: Awaited<ReturnType<typeof periodSummaryQuery>>): CurrencySummary[] {
  const valid: PeriodSummaryRow[] = [];
  for (const r of rows) {
    if (r.type !== "income" && r.type !== "expense") continue; // defensivo; el WHERE ya filtra
    valid.push({ ...r, type: r.type });
  }
  return buildPeriodSummary(valid);
}

export async function getPeriodSummary(
  userId: string,
  range: PeriodRange,
): Promise<CurrencySummary[]> {
  return summaryFromRows(await periodSummaryQuery(userId, range));
}

export type DashboardData = {
  hasAnyAccount: boolean; // incluye archivadas
  accounts: AccountListItem[]; // todas, orden de listAccountsQuery (activas primero)
  balances: CurrencyBalances[]; // solo activas
  summary: CurrencySummary[];
  categories: CategoryOption[]; // activas, ambos tipos
  budgets: BudgetListItem[];
  recent: TransactionListItem[];
  pendingCount: number; // ingresos/gastos por categorizar
};

/**
 * Dashboard en 4 peticiones en paralelo, todas filtradas por userId. Q2 es una sola petición
 * HTTP (db.batch) con 3 sentencias: resumen del periodo, categorías activas y conteo de pendientes por categorizar.
 */
export async function getDashboardData(
  userId: string,
  range: PeriodRange,
  budgetReferenceDate: string,
): Promise<DashboardData> {
  const [accountRows, [summaryRows, categoryRows, pendingRows], budgets, recent] = await Promise.all([
    listAccountsWithBalance(userId), // Q1
    getDb().batch([
      periodSummaryQuery(userId, range),
      activeCategoriesQuery(userId),
      pendingCountQuery(userId),
    ]), // Q2
    listBudgetsWithProgress(userId, budgetReferenceDate), // Q3
    listRecentTransactions(userId, DASHBOARD_RECENT_LIMIT), // Q4
  ]);
  let catRows = categoryRows;
  if (catRows.length === 0) {
    // Solo la primera vez: siembra las categorías por defecto si el usuario no tiene ninguna.
    catRows = (await listCategories(userId)).filter((c) => c.archivedAt === null);
  }
  const categoryOptions: CategoryOption[] = catRows.map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind as CategoryKindValue,
    color: c.color,
    icon: c.icon,
    archived: false,
  }));
  return {
    hasAnyAccount: accountRows.length > 0,
    accounts: accountRows,
    balances: groupBalancesByCurrency(accountRows),
    summary: summaryFromRows(summaryRows),
    categories: categoryOptions,
    budgets,
    recent,
    pendingCount: pendingRows[0]?.count ?? 0,
  };
}
