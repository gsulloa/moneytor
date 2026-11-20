import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { TX_DELTA_SQL, getAccountQuery } from "./accounts";
import { rowsOf } from "./bank-imports";

export type UpdateValueResult =
  | { ok: true; diffMinor: number } // diffMinor 0 = no se insertó ajuste
  | { ok: false; reason: "not_found" | "unavailable" };

/**
 * #119: registra la diferencia entre el valor informado y el saldo de la app a `date`.
 * Una sola sentencia: el CTE `b` valida propiedad, cuenta activa y tipo `other`.
 */
export async function updateAccountValue(
  userId: string,
  input: { accountId: string; reportedMinor: number; date: string },
): Promise<UpdateValueResult> {
  const db = getDb();
  const id = input.accountId;
  const v = String(input.reportedMinor);
  const result = await db.execute(sql`
    with b as (
      select a.id,
        a.initial_balance_minor
        + coalesce((select sum(${TX_DELTA_SQL}) from transactions t
                    where t.user_id = ${userId}::uuid and t.account_id = a.id and t.occurred_at <= ${input.date}::date), 0)
        + coalesce((select sum(av.amount_minor) from account_valuations av
                    where av.user_id = ${userId}::uuid and av.account_id = a.id and av.occurred_at <= ${input.date}::date), 0)
        as app
      from accounts a
      where a.id = ${id}::uuid and a.user_id = ${userId}::uuid and a.archived_at is null and a.type = 'other'
    ),
    ins as (
      insert into account_valuations (user_id, account_id, occurred_at, amount_minor)
      select ${userId}::uuid, b.id, ${input.date}::date, ${v}::bigint - b.app from b
      where ${v}::bigint - b.app <> 0
      returning amount_minor)
    select (${v}::bigint - b.app)::text as diff, (select count(*) from ins)::int as inserted from b`);
  const rows = rowsOf(result);
  if (rows.length === 1) return { ok: true, diffMinor: Number(String(rows[0].diff)) };
  const [acc] = await getAccountQuery(userId, id);
  return acc ? { ok: false, reason: "unavailable" } : { ok: false, reason: "not_found" };
}
