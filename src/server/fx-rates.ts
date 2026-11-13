import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { buildFxTable, type FxMonthRow, type FxTable } from "../lib/fx-rates";
import { CURRENCY_CODES, currencyExponent } from "../lib/money";
import { DEFAULT_FX_BANDS } from "../lib/sync-engine/fx";
import { pgErrorCode } from "./pg-errors";

/**
 * CTE de tasas propias hasta `maxEnd` (sin "with" inicial ni coma final):
 * cur_exp, bands, fx_obs (transferencias entre monedas + tickets con fx_rate_micro),
 * fx_ok (filtrado por DEFAULT_FX_BANDS) y fx_month (Σ por par orientado y mes).
 * Todas las tablas filtran por user_id.
 */
export function fxRateCtes(userId: string, maxEnd: string): SQL {
  const u = sql`${userId}::uuid`;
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
  return sql`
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
    )`;
}

/** coalesce(json_agg(...) from fx_month f [where …], '[]'::json). Requiere fxRateCtes en el WITH. */
export function fxMonthJson(where?: SQL): SQL {
  return sql`coalesce((select json_agg(json_build_object('from', f.from_cur, 'to', f.to_cur, 'month', f.month,
                                                   'fromMajor', f.from_major, 'toMajor', f.to_major))
                 from fx_month f
                 ${where ? sql`where ${where}` : sql``}), '[]'::json)`;
}

export function jsonRows(v: unknown): Record<string, unknown>[] {
  const raw: unknown = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

/** Solo nombre y SQLSTATE: nunca el mensaje, la query, los parámetros ni el userId. */
export function fxErrorCode(err: unknown): { name: string; code: string | undefined } {
  return { name: err instanceof Error ? err.name : typeof err, code: pgErrorCode(err) };
}

/** JSON de fx_month → FxTable; si el formato es inválido registra el error y devuelve tabla vacía. */
export function fxTableFromJson(v: unknown, tag: string): FxTable {
  try {
    const fxRows: FxMonthRow[] = jsonRows(v).map((f) => ({
      from: String(f.from),
      to: String(f.to),
      month: String(f.month),
      fromMajor: String(f.fromMajor),
      toMajor: String(f.toMajor),
    }));
    return buildFxTable(fxRows);
  } catch (err) {
    console.error(`[${tag}] Tasas con formato inválido; se usa el respaldo fijo.`, fxErrorCode(err));
    return buildFxTable([]);
  }
}
