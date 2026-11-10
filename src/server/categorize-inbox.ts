import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import type { CategoryKindValue } from "../lib/categories";
import {
  CATEGORIZE_MAX_IDS,
  buildMerchantGroups,
  countPending,
  historySuggestion,
  type InboxItem,
  type MerchantGroup,
  type PendingGroupRow,
  type UndoEntry,
} from "../lib/categorize-inbox";
import {
  UNCATEGORIZED_CATEGORY_NAME,
  buildCategorizer,
  type EntryKind,
} from "../lib/sync-engine/categorize";
import type { CategoryOption, TransactionCursor } from "../lib/transactions";
import { bankHistorySql, mapHistoryRow, rowsOf } from "./bank-imports";
import { listCategories } from "./categories";
import { listTransactions, uncategorizedSql } from "./transactions";

/*
 * Bandeja «Por categorizar». Cada consulta es un SQL builder exportado más un mapper, igual que
 * `bank-imports.ts`, para poder ejecutarlos contra un Postgres local con otro driver.
 */

/**
 * Categorizar en UNA sentencia. La categoría debe ser del usuario, activa, no «Por categorizar», y
 * solo se actualizan ingresos/gastos del usuario cuyo tipo coincide con el kind. `prev` es un
 * self-join que lee el snapshot previo de la sentencia (categoría anterior para deshacer) y
 * `FOR SHARE` evita la carrera con archivar o borrar la categoría, igual que `updateTransactionSql`.
 */
export function categorizeTransactionsSql(userId: string, ids: string[], categoryId: string): SQL {
  return sql`
    with cat as (
      select c.id, c.kind from categories c
      where c.id = ${categoryId}::uuid and c.user_id = ${userId}::uuid and c.archived_at is null
        and lower(c.name) <> lower(${UNCATEGORIZED_CATEGORY_NAME})
      for share of c
    )
    update transactions t
    set category_id = cat.id, updated_at = now()
    from cat, transactions prev
    where t.user_id = ${userId}::uuid
      and t.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)
      and t.type in ('income', 'expense')
      and t.type::text = cat.kind::text
      and prev.id = t.id and prev.user_id = ${userId}::uuid
    returning t.id::text as id, prev.category_id::text as previous_category_id`;
}

/**
 * Deshacer en UNA sentencia: solo si la fila sigue en la categoría asignada y el destino es null o
 * una «Por categorizar» del usuario del mismo kind (no sirve como vía genérica para escribir categorías).
 */
export function undoCategorizeSql(
  userId: string,
  assignedCategoryId: string,
  items: UndoEntry[],
): SQL {
  const payload = JSON.stringify(
    items.map((x) => ({ id: x.transactionId, prev: x.previousCategoryId })),
  );
  return sql`
    update transactions t
    set category_id = i.prev, updated_at = now()
    from jsonb_to_recordset(${payload}::jsonb) as i(id uuid, prev uuid)
    where t.id = i.id and t.user_id = ${userId}::uuid
      and t.type in ('income', 'expense')
      and t.category_id = ${assignedCategoryId}::uuid
      and (i.prev is null or exists (
            select 1 from categories c
            where c.id = i.prev and c.user_id = ${userId}::uuid
              and c.kind::text = t.type::text
              and lower(c.name) = lower(${UNCATEGORIZED_CATEGORY_NAME})))
    returning t.id::text as id`;
}

/** Contador y grupos de pendientes en una sola consulta agregada por (type, note). */
export function pendingGroupsSql(userId: string): SQL {
  return sql`
    select transactions.type::text as type, transactions.note, count(*)::int as count,
           to_json((array_agg(transactions.id order by transactions.occurred_at desc, transactions.id desc))[1:${CATEGORIZE_MAX_IDS}::int]) as ids
    from transactions
    left join categories on categories.id = transactions.category_id and categories.user_id = ${userId}::uuid
    where transactions.user_id = ${userId}::uuid and ${uncategorizedSql}
    group by transactions.type, transactions.note`;
}

export function mapPendingGroupRow(r: Record<string, unknown>): PendingGroupRow {
  return {
    type: r.type === "income" ? "income" : "expense",
    note: r.note == null ? null : String(r.note),
    count: Number(r.count),
    ids: Array.isArray(r.ids)
      ? r.ids.map(String)
      : typeof r.ids === "string"
        ? (JSON.parse(r.ids) as unknown[]).map(String)
        : [],
  };
}

export async function categorizeTransactions(
  userId: string,
  ids: string[],
  categoryId: string,
): Promise<UndoEntry[]> {
  const res = await getDb().execute(categorizeTransactionsSql(userId, ids, categoryId));
  return rowsOf(res).map((r) => ({
    transactionId: String(r.id),
    previousCategoryId: r.previous_category_id == null ? null : String(r.previous_category_id),
  }));
}

/** Devuelve la cantidad de movimientos restaurados. */
export async function undoCategorize(
  userId: string,
  assignedCategoryId: string,
  items: UndoEntry[],
): Promise<number> {
  const res = await getDb().execute(undoCategorizeSql(userId, assignedCategoryId, items));
  return rowsOf(res).length;
}

export type CategorizeInboxData = {
  items: InboxItem[];
  nextCursor: TransactionCursor | null;
  pendingCount: number;
  groups: MerchantGroup[];
  pickerCategories: CategoryOption[];
};

export async function getCategorizeInboxData(
  userId: string,
  cursor: TransactionCursor | null,
): Promise<CategorizeInboxData> {
  const db = getDb();
  const [categoryRows, page, g, h] = await Promise.all([
    listCategories(userId),
    listTransactions(userId, { uncategorized: true }, cursor),
    db.execute(pendingGroupsSql(userId)),
    db.execute(bankHistorySql(userId)),
  ]);
  const categorizer = buildCategorizer({
    categories: categoryRows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind as EntryKind,
      archived: r.archivedAt !== null,
    })),
    history: rowsOf(h).flatMap((r) => {
      const m = mapHistoryRow(r);
      return m ? [m] : [];
    }),
    rules: [],
  });
  const items: InboxItem[] = page.items.flatMap((t) =>
    t.type === "transfer"
      ? []
      : [
          {
            id: t.id,
            type: t.type,
            amountMinor: t.amountMinor,
            currency: t.account.currency,
            occurredAt: t.occurredAt,
            note: t.note,
            accountName: t.account.name,
            suggestionId: historySuggestion(categorizer, t.type, t.note),
          },
        ],
  );
  const groupRows = rowsOf(g).map(mapPendingGroupRow);
  const groups = buildMerchantGroups(groupRows).map((x) => ({
    ...x,
    suggestionId: historySuggestion(categorizer, x.type, x.sampleNote),
  }));
  const fallback = UNCATEGORIZED_CATEGORY_NAME.toLowerCase();
  const pickerCategories: CategoryOption[] = categoryRows
    .filter((c) => c.archivedAt === null && c.name.trim().toLowerCase() !== fallback)
    .map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind as CategoryKindValue,
      color: c.color,
      icon: c.icon,
      archived: false,
    }));
  return {
    items,
    nextCursor: page.nextCursor,
    pendingCount: countPending(groupRows),
    groups,
    pickerCategories,
  };
}
