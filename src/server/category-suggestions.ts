import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { UNCATEGORIZED_CATEGORY_NAME, type HistoryRow } from "../lib/sync-engine/categorize";
import { compactHistory } from "../lib/category-suggestions";
import { bankHistorySql, mapHistoryRow, rowsOf } from "./bank-imports";

/** Historial agregado de los últimos 365 días, activo y sin «Por categorizar». */
export function suggestionHistorySql(userId: string): SQL {
  return sql`
    select t.note, t.type::text as type, t.category_id, count(*)::int as count,
           max(t.occurred_at)::text as last_at
    from transactions t
    join categories c on c.id = t.category_id and c.user_id = ${userId}::uuid and c.archived_at is null
      and lower(c.name) <> lower(${UNCATEGORIZED_CATEGORY_NAME})
    where t.user_id = ${userId}::uuid and t.type in ('income', 'expense') and t.note is not null
      and t.occurred_at >= current_date - 365
    group by t.note, t.type, t.category_id
    order by count(*) desc, max(t.occurred_at) desc
    limit 2000`;
}

function mapRows(res: unknown): HistoryRow[] {
  return rowsOf(res).flatMap((r) => {
    const h = mapHistoryRow(r);
    return h ? [h] : [];
  });
}

/** Historial compacto por comercio (≤ 300 entradas) para sugerir categoría en el cliente. */
export async function listSuggestionHistory(userId: string): Promise<HistoryRow[]> {
  const res = await getDb().execute(suggestionHistorySql(userId));
  return compactHistory(mapRows(res));
}

/** Historial completo (el mismo del importador de bancos) para sugerir en la importación de plantilla. */
export async function listCategoryHistory(userId: string): Promise<HistoryRow[]> {
  const res = await getDb().execute(bankHistorySql(userId));
  return mapRows(res);
}
