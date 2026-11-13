import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { countedMinorSql } from "../db/reversal-sql";
import { budgets, categories, type BudgetPeriod } from "../db/schema";
import {
  BUDGET_PERIODS,
  type BudgetInput,
  type BudgetListItem,
  type BudgetPeriodValue,
  type BudgetUpdateInput,
} from "../lib/budgets";
import { summarizeBudgetSpend, type BudgetSpendGroup } from "../lib/budget-fx";
import { budgetStartsOn, periodFor, todayInTimeZone, type PeriodRange } from "../lib/periods";
import { rowsOf } from "./bank-imports";
import { fxErrorCode, fxMonthJson, fxRateCtes, fxTableFromJson, jsonRows } from "./fx-rates";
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
 * Presupuestos del usuario con el gasto del periodo en curso, en UNA sentencia: tasas de
 * transferencias entre monedas y tickets enlazados (filtradas por banda), gasto por moneda y mes.
 * La conversión se hace en `summarizeBudgetSpend`. Con `withFx: false` omite las tasas (reintento).
 * Solo `expense`, por su neto de devoluciones (#110), de la categoría, en cualquier moneda, dentro del rango del periodo.
 */
export function listBudgetsSql(
  userId: string,
  ranges: BudgetRanges,
  opts: { withFx: boolean } = { withFx: true },
): SQL {
  const u = sql`${userId}::uuid`;
  const periodStart = sql`(case when b.period = 'weekly' then ${ranges.weekly.start}::date else ${ranges.monthly.start}::date end)`;
  const periodEnd = sql`(case when b.period = 'weekly' then ${ranges.weekly.end}::date else ${ranges.monthly.end}::date end)`;

  const spendCte = sql`
    spend as (
      select b.id as budget_id, a.currency::text as currency, to_char(t.occurred_at, 'YYYY-MM') as month,
             sum(${countedMinorSql(userId, "t")})::text as minor, count(*)::int as n
      from budgets b
      join transactions t on t.user_id = ${u} and t.category_id = b.category_id and t.type = 'expense'
                         and t.occurred_at between ${periodStart} and ${periodEnd}
      join accounts a on a.id = t.account_id and a.user_id = ${u}
      where b.user_id = ${u} and ${countedMinorSql(userId, "t")} > 0
      group by b.id, a.currency, to_char(t.occurred_at, 'YYYY-MM')
    )`;

  const finalSelect = (fxColumn: SQL) => sql`
    select b.id, b.category_id, b.period::text as period, b.amount_minor::text as amount_minor,
           b.currency::text as currency, b.starts_on::text as starts_on,
           c.name as category_name, c.color as category_color, c.icon as category_icon,
           (c.archived_at is not null) as category_archived,
           coalesce((select json_agg(json_build_object('currency', s.currency, 'month', s.month,
                                                       'minor', s.minor, 'count', s.n))
                     from spend s where s.budget_id = b.id), '[]'::json) as spend,
           ${fxColumn} as fx
    from budgets b
    join categories c on c.id = b.category_id and c.user_id = ${u}
    where b.user_id = ${u} and b.starts_on <= ${periodEnd}
    order by lower(c.name), b.period, b.currency`;

  if (!opts.withFx) {
    return sql`with ${spendCte} ${finalSelect(sql`'[]'::json`)}`;
  }

  const maxEnd = ranges.weekly.end > ranges.monthly.end ? ranges.weekly.end : ranges.monthly.end;
  const fxColumn = fxMonthJson(sql`f.from_cur = b.currency::text or f.to_cur = b.currency::text`);

  return sql`
    with
    ${fxRateCtes(userId, maxEnd)},
    ${spendCte}
    ${finalSelect(fxColumn)}`;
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
  let res;
  try {
    res = await getDb().execute(listBudgetsSql(userId, ranges));
  } catch (err) {
    console.error("[budgets] Falló la consulta con tasas; se usa el respaldo fijo.", fxErrorCode(err));
    res = await getDb().execute(listBudgetsSql(userId, ranges, { withFx: false }));
  }
  const items: BudgetListItem[] = [];
  for (const r of rowsOf(res)) {
    const period = String(r.period) as BudgetPeriodValue;
    const currency = String(r.currency);
    const groups: BudgetSpendGroup[] = jsonRows(r.spend).map((g) => ({
      currency: String(g.currency),
      month: String(g.month),
      minor: BigInt(String(g.minor)),
      count: Number(g.count),
    }));
    const table = fxTableFromJson(r.fx, "budgets");
    items.push({
      id: String(r.id),
      categoryId: String(r.category_id),
      categoryName: String(r.category_name),
      categoryColor: r.category_color === null ? null : String(r.category_color),
      categoryIcon: r.category_icon === null ? null : String(r.category_icon),
      categoryArchived: r.category_archived === true,
      period,
      amountMinor: Number(r.amount_minor),
      currency,
      startsOn: String(r.starts_on),
      periodStart: ranges[period].start,
      periodEnd: ranges[period].end,
      ...summarizeBudgetSpend(currency, groups, table),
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
  referenceDate: string | null = null,
): Promise<BudgetMutationResult> {
  const startsOn = budgetStartsOn(todayInTimeZone(), referenceDate, input.period);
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
