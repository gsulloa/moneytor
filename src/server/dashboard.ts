import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { countedMinorSql } from "../db/reversal-sql";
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
import type { CategorySpendGroup } from "../lib/dashboard-fx";
import type { FxTable } from "../lib/fx-rates";
import type { AccountListItem } from "../lib/accounts";
import type { CategoryKindValue } from "../lib/categories";
import type { PeriodRange } from "../lib/periods";
import type { CategoryOption, TransactionListItem } from "../lib/transactions";
import { listAccountsWithBalance } from "./accounts";
import { rowsOf } from "./bank-imports";
import { fxErrorCode, fxMonthJson, fxRateCtes, fxTableFromJson, jsonRows } from "./fx-rates";
import { listBudgetsWithProgress } from "./budgets";
import { activeCategoriesQuery, listCategories } from "./categories";
import { openReviewsCountQuery } from "./sync-reviews";
import { listRecentTransactions, pendingCountQuery } from "./transactions";

export function periodSummaryQuery(userId: string, range: PeriodRange) {
  const db = getDb();
  // Ingresos/gastos del periodo por (moneda de la cuenta, tipo, categoría). Transferencias fuera (MT-7).
  // #110: devoluciones fuera y gastos por su neto (imputado en la fecha del gasto).
  const counted = countedMinorSql(userId, "transactions");
  const agg = db
    .select({
      currency: accounts.currency,
      type: transactions.type,
      categoryId: transactions.categoryId,
      totalMinor: sql<string>`sum(${counted})`.as("total_minor"),
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .where(
      and(
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
        gte(transactions.occurredAt, range.start),
        lte(transactions.occurredAt, range.end),
        sql`${counted} > 0`,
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

/**
 * Ingresos y gastos del periodo por (tipo, categoría, moneda de la cuenta, mes) + tasas propias
 * hasta el fin del periodo, en UNA sentencia que devuelve una fila con dos JSON. La conversión a
 * la moneda elegida se hace en `summarizeCategorySpend` (dona y lista, solo gastos) y en
 * `summarizePeriodTotals` (balance del hero). Con `withFx: false` omite las tasas (reintento).
 */
export function categorySpendFxSql(
  userId: string,
  range: PeriodRange,
  opts: { withFx: boolean } = { withFx: true },
): SQL {
  const u = sql`${userId}::uuid`;
  const spendCte = sql`
    spend as (
      select t.category_id, t.type::text as type, a.currency::text as currency,
             to_char(t.occurred_at, 'YYYY-MM') as month,
             sum(${countedMinorSql(userId, "t")})::text as minor, count(*)::int as n
      from transactions t
      join accounts a on a.id = t.account_id and a.user_id = ${u}
      where t.user_id = ${u} and t.type in ('income', 'expense') and ${countedMinorSql(userId, "t")} > 0
        and t.occurred_at between ${range.start}::date and ${range.end}::date
      group by t.category_id, t.type, a.currency, to_char(t.occurred_at, 'YYYY-MM')
    )`;
  const withClause = opts.withFx
    ? sql`${fxRateCtes(userId, range.end)}, ${spendCte}`
    : spendCte;
  const fxColumn = opts.withFx ? fxMonthJson() : sql`'[]'::json`;
  return sql`
    with ${withClause}
    select
      coalesce((select json_agg(json_build_object(
                  'categoryId', s.category_id, 'type', s.type, 'name', c.name, 'color', c.color, 'icon', c.icon,
                  'currency', s.currency, 'month', s.month, 'minor', s.minor, 'count', s.n))
                from spend s
                left join categories c on c.id = s.category_id and c.user_id = ${u}),
               '[]'::json) as spend,
      ${fxColumn} as fx`;
}

function categorySpendFromRow(row: Record<string, unknown> | undefined): {
  groups: CategorySpendGroup[];
  fxTable: FxTable;
} {
  const str = (v: unknown) => (v == null ? null : String(v));
  const groups = jsonRows(row?.spend)
    .filter((g) => g.type === "income" || g.type === "expense")
    .map((g) => ({
    type: g.type as "income" | "expense",
    categoryId: str(g.categoryId),
    categoryName: str(g.name),
    categoryColor: str(g.color),
    categoryIcon: str(g.icon),
    currency: String(g.currency),
    month: String(g.month),
    minor: BigInt(String(g.minor)),
    count: Number(g.count),
  }));
  return { groups, fxTable: fxTableFromJson(row?.fx, "dashboard") };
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
  reviewCount: number; // revisiones de bank-sync abiertas (#115)
  categorySpend: CategorySpendGroup[]; // ingresos y gastos del periodo por tipo/categoría/moneda/mes (todas las monedas; solo server)
  fxTable: FxTable; // tasas propias por mes (solo server; no pasar al cliente)
};

/**
 * Dashboard en 4 peticiones en paralelo, todas filtradas por userId. Q2 es una sola petición
 * HTTP (db.batch) con 5 sentencias: resumen del periodo, categorías activas, conteo de pendientes
 * por categorizar, gasto por categoría/moneda/mes con tasas y conteo de revisiones abiertas (#115).
 */
export async function getDashboardData(
  userId: string,
  range: PeriodRange,
  budgetReferenceDate: string,
): Promise<DashboardData> {
  const periodBatch = (withFx: boolean) =>
    getDb().batch([
      periodSummaryQuery(userId, range),
      activeCategoriesQuery(userId),
      pendingCountQuery(userId),
      getDb().execute(categorySpendFxSql(userId, range, { withFx })),
      openReviewsCountQuery(userId),
    ]);
  const q2 = periodBatch(true).catch((err: unknown) => {
    console.error("[dashboard] Falló la consulta con tasas; se usa el respaldo fijo.", fxErrorCode(err));
    return periodBatch(false);
  });
  const [accountRows, [summaryRows, categoryRows, pendingRows, spendRes, reviewRows], budgets, recent] =
    await Promise.all([
    listAccountsWithBalance(userId), // Q1
    q2, // Q2
    listBudgetsWithProgress(userId, budgetReferenceDate), // Q3
    listRecentTransactions(userId, DASHBOARD_RECENT_LIMIT), // Q4
  ]);
  const { groups, fxTable } = categorySpendFromRow(rowsOf(spendRes)[0]);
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
    reviewCount: reviewRows[0]?.count ?? 0,
    categorySpend: groups,
    fxTable,
  };
}
