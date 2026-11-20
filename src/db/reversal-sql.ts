import { sql, type SQL } from "drizzle-orm";

/**
 * #110. `alias` = nombre SQL de la fila de `transactions` en la consulta externa ("transactions" en
 * el query builder sin alias, "t" en SQL crudo). Constante del código, nunca entrada del usuario.
 * Σ de las devoluciones (income) del grupo de la fila; 0 si no tiene grupo. No filtra por fecha:
 * el neto se imputa en la fecha del gasto aunque la devolución caiga en otro periodo.
 */
export function groupRefundedMinorSql(userId: string, alias: string): SQL {
  const a = sql.identifier(alias);
  return sql`(case when ${a}.reversal_group_id is null then 0::bigint else (
    select coalesce(sum(rr.amount_minor), 0)::bigint from transactions rr
    where rr.user_id = ${userId}::uuid and rr.type = 'income'
      and rr.reversal_group_id = ${a}.reversal_group_id) end)`;
}

/**
 * Monto que cuenta en ingresos/gastos: marcada como duplicado (#118) → 0; sin grupo → amount; devolución (income con grupo) → 0;
 * gasto con grupo → amount − Σ devoluciones (neto). Los totales filtran `> 0` (reverso total fuera).
 * Espejo puro: `countedMinor` en src/lib/reversals.ts.
 */
export function countedMinorSql(userId: string, alias: string): SQL {
  const a = sql.identifier(alias);
  return sql`(case when ${a}.duplicate_of is not null then 0::bigint
    when ${a}.reversal_group_id is null then ${a}.amount_minor
    when ${a}.type = 'income' then 0::bigint
    else ${a}.amount_minor - ${groupRefundedMinorSql(userId, alias)} end)`;
}
