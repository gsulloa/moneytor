import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import type { CategoryKindValue } from "../lib/categories";
import {
  CATEGORIZE_MAX_IDS,
  buildMerchantGroups,
  countPending,
  historySuggestion,
  toAiSuggestion,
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
import {
  REVERSAL_PROPOSALS_SHOWN,
  matchReversalPairs,
  type ReversalProposal,
} from "../lib/reversals";
import type { CategoryOption, TransactionCursor } from "../lib/transactions";
import { bankHistorySql, mapHistoryRow, rowsOf } from "./bank-imports";
import { listCategories } from "./categories";
import { mapReversalEdgeRow, reversalProposalsSql } from "./reversals";
import { listTransactionRows, uncategorizedSql } from "./transactions";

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
    set category_id = cat.id, updated_at = now(), suggested_category_id = null,
        suggestion_confidence = null, suggestion_reason = null, suggestion_flag = null
    from cat, transactions prev
    where t.user_id = ${userId}::uuid
      and t.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)
      and t.type in ('income', 'expense')
      and t.type::text = cat.kind::text
      and prev.id = t.id and prev.user_id = ${userId}::uuid
    returning t.id::text as id, prev.category_id::text as previous_category_id`;
}

/**
 * «Aceptar todas» en UNA sentencia. La categoría sale de la propia fila (`suggested_category_id`),
 * nunca del cliente, y se revalida: del usuario, activa, mismo kind y no «Por categorizar». Solo
 * filas aún pendientes, con confianza alta y sin bandera de traspaso propio.
 */
export function acceptSuggestionsSql(userId: string, ids: string[]): SQL {
  return sql`
    with cand as (
      select t.id, c.id as cat_id, t.category_id as prev_cat
      from transactions t
      join categories c on c.id = t.suggested_category_id and c.user_id = ${userId}::uuid
           and c.archived_at is null and c.kind::text = t.type::text
           and lower(c.name) <> lower(${UNCATEGORIZED_CATEGORY_NAME})
      left join categories cur on cur.id = t.category_id and cur.user_id = ${userId}::uuid
      where t.user_id = ${userId}::uuid
        and t.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)
        and t.type in ('income', 'expense')
        and (t.category_id is null or lower(cur.name) = lower(${UNCATEGORIZED_CATEGORY_NAME}))
        and t.suggestion_confidence = 'high' and t.suggestion_flag is null
      for share of c
    )
    update transactions t
    set category_id = cand.cat_id, updated_at = now(), suggested_category_id = null,
        suggestion_confidence = null, suggestion_reason = null, suggestion_flag = null
    from cand
    where t.id = cand.id and t.user_id = ${userId}::uuid
    returning t.id::text as id, cand.cat_id::text as category_id,
              cand.prev_cat::text as previous_category_id`;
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
    where transactions.user_id = ${userId}::uuid and ${uncategorizedSql(userId)}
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

export async function acceptHighConfidenceSuggestions(
  userId: string,
  ids: string[],
): Promise<{ categoryId: string; undo: UndoEntry[] }[]> {
  const res = await getDb().execute(acceptSuggestionsSql(userId, ids));
  const groups = new Map<string, UndoEntry[]>();
  for (const r of rowsOf(res)) {
    const categoryId = String(r.category_id);
    const list = groups.get(categoryId) ?? [];
    list.push({
      transactionId: String(r.id),
      previousCategoryId: r.previous_category_id == null ? null : String(r.previous_category_id),
    });
    groups.set(categoryId, list);
  }
  return [...groups].map(([categoryId, undo]) => ({ categoryId, undo }));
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
  reversalProposals: ReversalProposal[];
  reversalProposalCount: number;
};

export async function getCategorizeInboxData(
  userId: string,
  cursor: TransactionCursor | null,
): Promise<CategorizeInboxData> {
  const db = getDb();
  const [categoryRows, page, [g, rp], h] = await Promise.all([
    listCategories(userId),
    listTransactionRows(userId, { uncategorized: true }, cursor),
    db.batch([db.execute(pendingGroupsSql(userId)), db.execute(reversalProposalsSql(userId))]),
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
  const validCategories = new Map<string, EntryKind>(
    pickerCategories.map((c) => [c.id, c.kind as EntryKind]),
  );
  const items: InboxItem[] = page.rows.flatMap((r) => {
    const type = r.type;
    if (type !== "income" && type !== "expense") return [];
    return [
      {
        id: r.id,
        type,
        amountMinor: r.amountMinor,
        currency: r.accountCurrency,
        occurredAt: r.occurredAt,
        note: r.note,
        accountName: r.accountName,
        suggestionId: historySuggestion(categorizer, type, r.note),
        aiSuggestion: toAiSuggestion(r, type, validCategories),
      },
    ];
  });
  const groupRows = rowsOf(g).map(mapPendingGroupRow);
  const groups = buildMerchantGroups(groupRows).map((x) => ({
    ...x,
    suggestionId: historySuggestion(categorizer, x.type, x.sampleNote),
  }));
  const pairs = matchReversalPairs(rowsOf(rp).map(mapReversalEdgeRow));
  return {
    items,
    nextCursor: page.nextCursor,
    pendingCount: countPending(groupRows),
    groups,
    pickerCategories,
    reversalProposals: pairs.slice(0, REVERSAL_PROPOSALS_SHOWN),
    reversalProposalCount: pairs.length,
  };
}
