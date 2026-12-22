import { sql, type SQL } from "drizzle-orm";
import { CURRENCY_CODES, currencyExponent } from "../lib/money.ts";

/**
 * Mediana por par (lo < hi, orden alfabético) de las transferencias entre monedas del usuario con salida
 * en [since, until]: unidades de `lo` por 1 `hi`. Una fila `{lo, hi, median, n}` por par.
 * Todas las tablas filtran por user_id.
 */
export function fxHistorySql(userId: string, since: string, until: string): SQL {
  const u = sql`${userId}::uuid`;
  const curValues = sql.join(
    CURRENCY_CODES.map((c) => sql`(${c}::text, ${currencyExponent(c)}::int)`),
    sql`, `,
  );
  return sql`
    with cur_exp(code, exp) as (values ${curValues}),
    obs as (
      select ao.currency::text as from_cur, ai.currency::text as to_cur,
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
        and ao.currency <> ai.currency and o.amount_minor > 0 and i.amount_minor > 0
        and o.occurred_at between ${since}::date and ${until}::date
    )
    select least(from_cur, to_cur) as lo, greatest(from_cur, to_cur) as hi,
           percentile_cont(0.5) within group (order by
             (case when from_cur < to_cur then from_major / to_major else to_major / from_major end)::float8) as median,
           count(*)::int as n
    from obs group by 1, 2
  `;
}
