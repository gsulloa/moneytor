import "server-only";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, budgets, categories, transactions, type BudgetPeriod } from "../db/schema";
import {
  BUDGET_PERIODS,
  type BudgetInput,
  type BudgetListItem,
  type BudgetPeriodValue,
  type BudgetUpdateInput,
} from "../lib/budgets";
import { isCurrencyCode } from "../lib/money";
import { periodFor, todayInTimeZone, type PeriodRange } from "../lib/periods";
import { UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";

// tsc falla si el enum de la DB y la constante del cliente divergen.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const periodsInSync: Same<BudgetPeriod, BudgetPeriodValue> = true;
void periodsInSync;
void BUDGET_PERIODS;

export type BudgetRanges = { weekly: PeriodRange; monthly: PeriodRange };
export type BudgetMutationError =
  | "not_found"
  | "duplicate"
  | "category_invalid"
  | "category_not_expense"
  | "category_archived";
export type BudgetMutationResult = { ok: true } | { ok: false; error: BudgetMutationError };

/**
 * Presupuestos del usuario con el gasto del periodo en curso, en UNA sentencia.
 * Solo `expense` (transfer nunca; además no tiene categoría), misma categoría,
 * cuentas del usuario con la moneda del presupuesto, dentro del rango del periodo.
 */
export function listBudgetsQuery(userId: string, ranges: BudgetRanges) {
  const db = getDb();
  const periodStart = sql`(case when ${budgets.period} = 'weekly' then ${ranges.weekly.start}::date else ${ranges.monthly.start}::date end)`;
  const periodEnd = sql`(case when ${budgets.period} = 'weekly' then ${ranges.weekly.end}::date else ${ranges.monthly.end}::date end)`;

  const s = db
    .select({
      budgetId: budgets.id,
      spentMinor: sql<string>`sum(${transactions.amountMinor})`.as("spent_minor"),
    })
    .from(budgets)
    .innerJoin(
      transactions,
      and(
        eq(transactions.userId, userId),
        eq(transactions.categoryId, budgets.categoryId),
        eq(transactions.type, "expense"),
        sql`${transactions.occurredAt} between ${periodStart} and ${periodEnd}`,
      ),
    )
    .innerJoin(
      accounts,
      and(
        eq(accounts.id, transactions.accountId),
        eq(accounts.userId, userId),
        eq(accounts.currency, budgets.currency),
      ),
    )
    .where(eq(budgets.userId, userId))
    .groupBy(budgets.id)
    .as("s");

  return db
    .select({
      id: budgets.id,
      categoryId: budgets.categoryId,
      period: budgets.period,
      amountMinor: budgets.amountMinor,
      currency: budgets.currency,
      startsOn: budgets.startsOn,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      categoryArchivedAt: categories.archivedAt,
      spentMinor: sql<number>`coalesce(${s.spentMinor}, 0)::bigint`.mapWith(Number),
    })
    .from(budgets)
    .innerJoin(categories, and(eq(categories.id, budgets.categoryId), eq(categories.userId, userId)))
    .leftJoin(s, eq(s.budgetId, budgets.id))
    .where(and(eq(budgets.userId, userId), sql`${budgets.startsOn} <= ${periodEnd}`))
    .orderBy(asc(sql`lower(${categories.name})`), asc(budgets.period), asc(budgets.currency));
}

/** Presupuestos del usuario con el gasto del periodo que contiene `referenceDate` ("YYYY-MM-DD"). */
export async function listBudgetsWithProgress(
  userId: string,
  referenceDate: string,
): Promise<BudgetListItem[]> {
  const ranges: BudgetRanges = {
    weekly: periodFor(referenceDate, "weekly"),
    monthly: periodFor(referenceDate, "monthly"),
  };
  const rows = await listBudgetsQuery(userId, ranges);
  const items: BudgetListItem[] = [];
  for (const r of rows) {
    if (!isCurrencyCode(r.currency)) continue; // moneda desconocida: formatMoney lanzaría
    const period = r.period as BudgetPeriodValue;
    items.push({
      id: r.id,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      categoryColor: r.categoryColor,
      categoryIcon: r.categoryIcon,
      categoryArchived: r.categoryArchivedAt !== null,
      period,
      amountMinor: r.amountMinor,
      currency: r.currency,
      startsOn: r.startsOn,
      periodStart: ranges[period].start,
      periodEnd: ranges[period].end,
      spentMinor: r.spentMinor,
    });
  }
  return items;
}

export function insertBudgetSql(userId: string, input: BudgetInput, startsOn: string): SQL {
  return sql`
    insert into budgets (user_id, category_id, period, amount_minor, currency, starts_on)
    select ${userId}::uuid, categories.id, ${input.period}::budget_period,
           ${input.amountMinor}::bigint, ${input.currency}, ${startsOn}::date
    from categories
    where categories.id = ${input.categoryId}::uuid
      and categories.user_id = ${userId}::uuid
      and categories.kind = 'expense'
      and categories.archived_at is null
    for share of categories
    returning budgets.id`;
}

export async function createBudget(
  userId: string,
  input: BudgetInput,
): Promise<BudgetMutationResult> {
  const startsOn = todayInTimeZone();
  let res;
  try {
    res = await getDb().execute(insertBudgetSql(userId, input, startsOn));
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, error: "duplicate" };
    throw e;
  }
  if ((res.rows as { id: string }[]).length === 1) return { ok: true };

  // Diagnóstico (solo para el mensaje): por qué no se insertó.
  const [cat] = await getDb()
    .select({ kind: categories.kind, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.id, input.categoryId), eq(categories.userId, userId)))
    .limit(1);
  if (!cat) return { ok: false, error: "category_invalid" };
  if (cat.kind !== "expense") return { ok: false, error: "category_not_expense" };
  if (cat.archivedAt !== null) return { ok: false, error: "category_archived" };
  return { ok: false, error: "category_invalid" };
}

export async function updateBudget(
  userId: string,
  id: string,
  input: BudgetUpdateInput,
): Promise<BudgetMutationResult> {
  try {
    const rows = await getDb()
      .update(budgets)
      .set({ period: input.period, amountMinor: input.amountMinor, currency: input.currency })
      .where(and(eq(budgets.id, id), eq(budgets.userId, userId)))
      .returning({ id: budgets.id });
    return rows.length === 1 ? { ok: true } : { ok: false, error: "not_found" };
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, error: "duplicate" };
    throw e;
  }
}

export async function deleteBudget(userId: string, id: string): Promise<BudgetMutationResult> {
  const rows = await getDb()
    .delete(budgets)
    .where(and(eq(budgets.id, id), eq(budgets.userId, userId)))
    .returning({ id: budgets.id });
  return rows.length === 1 ? { ok: true } : { ok: false, error: "not_found" };
}
