// Consultas del script de propuestas. TODAS reciben `userId` (de findUserIdByEmail) y filtran por él.
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { categories, transactions } from "../../../src/db/schema.ts";
import { UNCATEGORIZED_CATEGORY_NAME } from "../../../src/lib/sync-engine/categorize.ts";
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { REASON_DB_MAX } from "./parse.ts";
import type { ParsedSuggestion } from "./parse.ts";
import type { SuggestItem } from "./prompt.ts";

/** Pendientes (sin categoría o en «Por categorizar») con glosa. `redo` incluye los ya propuestos. */
export async function listPendingForSuggestion(
  db: ScriptDb,
  userId: string,
  o: { limit: number; redo: boolean },
): Promise<SuggestItem[]> {
  const rows = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      note: transactions.note,
      occurredAt: transactions.occurredAt,
    })
    .from(transactions)
    .leftJoin(
      categories,
      and(eq(categories.id, transactions.categoryId), eq(categories.userId, userId)),
    )
    .where(
      and(
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
        sql`(${transactions.categoryId} is null or lower(${categories.name}) = lower(${UNCATEGORIZED_CATEGORY_NAME}))`,
        sql`nullif(btrim(${transactions.note}), '') is not null`,
        o.redo ? undefined : isNull(transactions.suggestedAt),
      ),
    )
    .orderBy(desc(transactions.occurredAt), desc(transactions.id))
    .limit(o.limit);
  const out: SuggestItem[] = [];
  for (const r of rows) {
    if (r.note === null || (r.type !== "income" && r.type !== "expense")) continue;
    out.push({ id: r.id, type: r.type, note: r.note, occurredAt: String(r.occurredAt) });
  }
  return out;
}

/** Nombre del titular: solo para sanear glosas; nunca se imprime ni se envía. */
export async function findUserDisplayName(db: ScriptDb, userId: string): Promise<string | null> {
  const rows = await db.execute<{ name: string | null }>(
    sql`select name from neon_auth."user" where id = ${userId}::uuid limit 1`,
  );
  const name = rows[0]?.name;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}

export function writeSuggestionsSql(userId: string, rows: ParsedSuggestion[]): SQL {
  const payload = JSON.stringify(
    rows.map((r) => ({
      id: r.transactionId,
      category_id: r.categoryId,
      confidence: r.confidence,
      reason: r.reason.slice(0, REASON_DB_MAX),
      own_transfer: r.ownTransfer,
    })),
  );
  return sql`
    with i as (
      select * from jsonb_to_recordset(${payload}::jsonb)
        as x(id uuid, category_id uuid, confidence text, reason text, own_transfer boolean)
    ),
    ok as (
      select i.id, c.id as category_id, i.confidence, i.reason, i.own_transfer
      from i
      join transactions t on t.id = i.id and t.user_id = ${userId}::uuid and t.type in ('income','expense')
      left join categories cur on cur.id = t.category_id and cur.user_id = ${userId}::uuid
      left join categories c on c.id = i.category_id and c.user_id = ${userId}::uuid
           and c.archived_at is null and c.kind::text = t.type::text
           and lower(c.name) <> lower(${UNCATEGORIZED_CATEGORY_NAME})
      where (t.category_id is null or lower(cur.name) = lower(${UNCATEGORIZED_CATEGORY_NAME}))
        and (i.category_id is null or c.id is not null)
        and not (i.own_transfer and i.category_id is not null)
    )
    update transactions t
    set suggested_category_id = ok.category_id,
        suggestion_confidence = ok.confidence,
        suggestion_reason = left(ok.reason, ${REASON_DB_MAX}),
        suggestion_flag = case when ok.own_transfer then 'own_transfer' else null end,
        suggested_at = now()
    from ok
    where t.id = ok.id and t.user_id = ${userId}::uuid
    returning t.id::text as id
  `;
}

/** Escribe las propuestas (ownership check dentro del SQL). Devuelve las filas escritas. */
export async function writeSuggestions(
  db: ScriptDb,
  userId: string,
  rows: ParsedSuggestion[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const res = await db.execute<{ id: string }>(writeSuggestionsSql(userId, rows));
  return res.length;
}
