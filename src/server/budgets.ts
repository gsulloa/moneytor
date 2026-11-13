import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { budgets, categories, type BudgetPeriod } from "../db/schema";
import {
  BUDGET_PERIODS,
  type BudgetInput,
  type BudgetListItem,
  type BudgetPeriodValue,
  type BudgetUpdateInput,
} from "../lib/budgets";
import {
  buildFxTable,
  summarizeBudgetSpend,
  type BudgetSpendGroup,
  type FxMonthRow,
  type FxTable,
} from "../lib/budget-fx";
import { CURRENCY_CODES, currencyExponent } from "../lib/money";
import { DEFAULT_FX_BANDS } from "../lib/sync-engine/fx";
import { budgetStartsOn, periodFor, todayInTimeZone, type PeriodRange } from "../lib/periods";
import { rowsOf } from "./bank-imports";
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
 * Solo `expense` de la categoría, en cualquier moneda, dentro del rango del periodo.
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
             sum(t.amount_minor)::text as minor, count(*)::int as n
      from budgets b
      join transactions t on t.user_id = ${u} and t.category_id = b.category_id and t.type = 'expense'
                         and t.occurred_at between ${periodStart} and ${periodEnd}
      join accounts a on a.id = t.account_id and a.user_id = ${u}
      where b.user_id = ${u}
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
  const curValues = sql.join(
    CURRENCY_CODES.map((c) => sql`(${c}::text, ${currencyExponent(c)}::int)`),
    sql`, `,
  );
  // DEFAULT_FX_BANDS tiene entradas fijas; si quedara vacío, esta VALUES sería inválida.
  const bandValues = sql.join(
    [...DEFAULT_FX_BANDS.values()].map((bd) => {
      const [lo, hi] = [bd.numerator, bd.denominator].sort();
      return sql`(${lo}::text, ${hi}::text, ${bd.numerator}::text, ${String(bd.min)}::numeric, ${String(bd.max)}::numeric)`;
    }),
    sql`, `,
  );

  const fxColumn = sql`coalesce((select json_agg(json_build_object('from', f.from_cur, 'to', f.to_cur, 'month', f.month,
                                                   'fromMajor', f.from_major, 'toMajor', f.to_major))
                 from fx_month f
                 where f.from_cur = b.currency::text or f.to_cur = b.currency::text), '[]'::json)`;

  return sql`
    with
    cur_exp(code, exp) as (values ${curValues}),
    bands(lo, hi, num, min_rate, max_rate) as (values ${bandValues}),
    fx_obs as (
      select ao.currency::text as from_cur, ai.currency::text as to_cur,
             to_char(o.occurred_at, 'YYYY-MM') as month,
             o.amount_minor::numeric / power(10::numeric, eo.exp) as from_major,
             i.amount_minor::numeric / power(10::numeric, ei.exp) as to_major
      from transactions o
      join transactions i on i.transfer_group_id = o.transfer_group_id and i.user_id = ${u}
                         and i.type = 'transfer' and i.transfer_direction = 'in'
      join accounts ao on ao.id = o.account_id and ao.user_id = ${u}
      join accounts ai on ai.id = i.account_id and ai.user_id = ${u}
      join cur_exp eo on eo.code = ao.currency::text
      join cur_exp ei on ei.code = ai.currency::text
      where o.user_id = ${u} and o.type = 'transfer' and o.transfer_direction = 'out'
        and ao.currency <> ai.currency and o.occurred_at <= ${maxEnd}::date
      union all
      select r.currency::text, a.currency::text, to_char(t.occurred_at, 'YYYY-MM'),
             (t.amount_minor::numeric / power(10::numeric, ea.exp)) * 1000000 / r.fx_rate_micro,
             t.amount_minor::numeric / power(10::numeric, ea.exp)
      from receipts r
      join transactions t on t.id = r.transaction_id and t.user_id = ${u}
      join accounts a on a.id = t.account_id and a.user_id = ${u}
      join cur_exp er on er.code = r.currency::text
      join cur_exp ea on ea.code = a.currency::text
      where r.user_id = ${u} and r.transaction_id is not null and r.fx_rate_micro is not null
        and r.currency <> a.currency and t.occurred_at <= ${maxEnd}::date
    ),
    fx_ok as (
      select o.* from fx_obs o
      left join bands bd on bd.lo = least(o.from_cur, o.to_cur) and bd.hi = greatest(o.from_cur, o.to_cur)
      where o.from_major > 0 and o.to_major > 0
        and (bd.lo is null or
             (case when bd.num = o.to_cur then o.to_major / o.from_major
                   else o.from_major / o.to_major end) between bd.min_rate and bd.max_rate)
    ),
    fx_month as (
      select from_cur, to_cur, month,
             round(sum(from_major), 6)::text as from_major, round(sum(to_major), 6)::text as to_major
      from fx_ok group by from_cur, to_cur, month
    ),
    ${spendCte}
    ${finalSelect(fxColumn)}`;
}

function jsonRows(v: unknown): Record<string, unknown>[] {
  const raw: unknown = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

/** Solo nombre y SQLSTATE: nunca el mensaje, la query, los parámetros ni el userId. */
function errorCode(err: unknown): { name: string; code: string | undefined } {
  return { name: err instanceof Error ? err.name : typeof err, code: pgErrorCode(err) };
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
    console.error("[budgets] Falló la consulta con tasas; se usa el respaldo fijo.", errorCode(err));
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
    let table: FxTable;
    try {
      const fxRows: FxMonthRow[] = jsonRows(r.fx).map((f) => ({
        from: String(f.from),
        to: String(f.to),
        month: String(f.month),
        fromMajor: String(f.fromMajor),
        toMajor: String(f.toMajor),
      }));
      table = buildFxTable(fxRows);
    } catch (err) {
      console.error("[budgets] Tasas con formato inválido; se usa el respaldo fijo.", errorCode(err));
      table = buildFxTable([]);
    }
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
