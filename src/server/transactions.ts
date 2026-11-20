import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "../db";
import { countedMinorSql, groupRefundedMinorSql } from "../db/reversal-sql";
import {
  accounts,
  categories,
  receipts,
  transactions,
  type CategoryKind,
  type TransactionType,
  type TransferDirection,
} from "../db/schema";
import type { CategoryKindValue } from "../lib/categories";
import { isCurrencyCode, type CurrencyCode } from "../lib/money";
import type { PeriodRange } from "../lib/periods";
import { buildReversalInfo } from "../lib/reversals";
import { EXPORT_MAX_ROWS, type ExportRow } from "../lib/transactions-export";
import {
  TRANSACTIONS_PAGE_SIZE,
  type EntryType,
  type TransactionCursor,
  type TransactionFilters,
  type TransactionInput,
  type TransactionListItem,
  type TransactionTypeValue,
  type TransferDirectionValue,
} from "../lib/transactions";
import { UNCATEGORIZED_CATEGORY_NAME } from "../lib/sync-engine/categorize";
import { getAccountQuery } from "./accounts";

/**
 * Pendiente de categorizar: ingreso/gasto sin categoría o en «Por categorizar» (cualquier kind) y que
 * cuente en totales: sin devoluciones ni reversos totales (#110).
 * Requiere `categories` unido (con user_id) y las tablas sin alias.
 */
export function uncategorizedSql(userId: string): SQL {
  return sql`(transactions.type in ('income', 'expense') and ${countedMinorSql(userId, "transactions")} > 0 and (transactions.category_id is null or lower(categories.name) = lower(${UNCATEGORIZED_CATEGORY_NAME})))`;
}

export function pendingCountQuery(userId: string) {
  return getDb()
    .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
    .from(transactions)
    .leftJoin(
      categories,
      and(eq(categories.id, transactions.categoryId), eq(categories.userId, userId)),
    )
    .where(and(eq(transactions.userId, userId), uncategorizedSql(userId)));
}

// tsc falla si los enums de la DB y las constantes del cliente divergen.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const entryTypesInSync: Same<Exclude<TransactionType, "transfer">, EntryType> = true;
const kindsInSync: Same<CategoryKind, EntryType> = true;
const txTypesInSync: Same<TransactionType, TransactionTypeValue> = true;
void entryTypesInSync;
void kindsInSync;
const directionsInSync: Same<TransferDirection, TransferDirectionValue> = true;
void txTypesInSync;
void directionsInSync;

/*
 * Escrituras atómicas en UNA sentencia (el driver neon-http no tiene transacciones
 * interactivas): `INSERT ... SELECT ... FOR SHARE OF accounts, categories` y
 * `WITH refs AS (... FOR SHARE) UPDATE ... FROM refs`, con todas las validaciones
 * (ownership, moneda, kind, archivadas) en el WHERE.
 * Las transferencias se escriben en `./transfers.ts`.
 *
 * Carreras con MT-4/MT-5 (READ COMMITTED):
 * - Borrar categoría/cuenta en paralelo: seguro (FOR SHARE choca con el DELETE).
 * - Cambio de kind/archivado/moneda que llega primero: seguro; el FOR SHARE espera el
 *   lock y re-evalúa el WHERE sobre la fila nueva => 0 filas.
 * - Ventana residual aceptada: si el INSERT toma el lock primero y el UPDATE de
 *   categories/accounts de MT-4/MT-5 arranca durante la sentencia, su NOT EXISTS no ve
 *   el movimiento sin commit y puede cambiar kind/moneda igual. Cerrarla requiere
 *   SERIALIZABLE o transacción interactiva. Ver docs/architecture.md#movimientos.
 */

export type TransactionFailureReason =
  | "not_found"
  | "account_invalid"
  | "account_archived"
  | "currency_changed"
  | "category_invalid"
  | "category_archived"
  | "category_kind_mismatch"
  | "reversal_locked"
  | "conflict";
export type TransactionMutationResult =
  | { ok: true }
  | { ok: false; reason: TransactionFailureReason };

export function listTransactionsQuery(
  userId: string,
  filters: TransactionFilters,
  cursor: TransactionCursor | null,
  limit = TRANSACTIONS_PAGE_SIZE + 1,
) {
  const conds: SQL[] = [eq(transactions.userId, userId), isNull(transactions.duplicateOf)];
  if (filters.accountId) conds.push(eq(transactions.accountId, filters.accountId));
  if (filters.categoryId) conds.push(eq(transactions.categoryId, filters.categoryId));
  if (filters.uncategorized) conds.push(uncategorizedSql(userId));
  if (filters.from) conds.push(gte(transactions.occurredAt, filters.from));
  if (filters.to) conds.push(lte(transactions.occurredAt, filters.to));
  // Una fila por transferencia: sin filtro de cuenta solo se muestra la pata de salida.
  if (!filters.accountId) {
    conds.push(sql`(${transactions.type} <> 'transfer' or ${transactions.transferDirection} = 'out')`);
  }
  const cp = alias(transactions, "cp");
  const cpa = alias(accounts, "cpa");
  const rx = alias(transactions, "rx");
  if (cursor) {
    conds.push(
      sql`(${transactions.occurredAt}, ${transactions.id}) < (${cursor.occurredAt}::date, ${cursor.id}::uuid)`,
    );
  }
  return getDb()
    .select({
      id: transactions.id,
      type: transactions.type,
      amountMinor: transactions.amountMinor,
      occurredAt: transactions.occurredAt,
      note: transactions.note,
      source: transactions.source,
      accountId: accounts.id,
      accountName: accounts.name,
      accountCurrency: accounts.currency,
      accountArchivedAt: accounts.archivedAt,
      categoryId: categories.id,
      categoryName: categories.name,
      categoryKind: categories.kind,
      categoryColor: categories.color,
      suggestedCategoryId: transactions.suggestedCategoryId,
      suggestionConfidence: transactions.suggestionConfidence,
      suggestionReason: transactions.suggestionReason,
      suggestionFlag: transactions.suggestionFlag,
      categoryIcon: categories.icon,
      categoryArchivedAt: categories.archivedAt,
      transferGroupId: transactions.transferGroupId,
      transferDirection: transactions.transferDirection,
      cpAmountMinor: cp.amountMinor,
      cpAccountId: cpa.id,
      cpAccountName: cpa.name,
      cpAccountCurrency: cpa.currency,
      cpAccountArchivedAt: cpa.archivedAt,
      receiptId: receipts.id,
      reversalGroupId: transactions.reversalGroupId,
      appConverted: sql<boolean>`(${transactions.appConvertedAt} is not null or ${cp.appConvertedAt} is not null)`,
      reversalRefundedMinor: sql<number>`${groupRefundedMinorSql(userId, "transactions")}`.mapWith(Number),
      rxId: rx.id,
      rxAmountMinor: rx.amountMinor,
      rxOccurredAt: rx.occurredAt,
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .leftJoin(
      categories,
      and(eq(categories.id, transactions.categoryId), eq(categories.userId, userId)),
    )
    .leftJoin(
      cp,
      and(
        eq(cp.transferGroupId, transactions.transferGroupId),
        ne(cp.id, transactions.id),
        eq(cp.userId, userId),
      ),
    )
    .leftJoin(cpa, and(eq(cpa.id, cp.accountId), eq(cpa.userId, userId)))
    // receipts_transaction_id_uq (único parcial) garantiza a lo sumo una fila: no duplica movimientos.
    .leftJoin(receipts, and(eq(receipts.transactionId, transactions.id), eq(receipts.userId, userId)))
    // transactions_reversal_expense_uq garantiza a lo sumo un gasto por grupo: no duplica movimientos.
    .leftJoin(
      rx,
      and(
        eq(transactions.type, "income"),
        eq(rx.reversalGroupId, transactions.reversalGroupId),
        eq(rx.type, "expense"),
        eq(rx.userId, userId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(transactions.occurredAt), desc(transactions.id))
    .limit(limit);
}

export type TransactionRow = Awaited<ReturnType<typeof listTransactionsQuery>>[number];

function toTransactionListItem(r: TransactionRow): TransactionListItem {
  return {
    id: r.id,
    type: r.type as TransactionTypeValue,
    amountMinor: r.amountMinor,
    occurredAt: r.occurredAt,
    note: r.note,
    source: r.source,
    account: {
      id: r.accountId,
      name: r.accountName,
      currency: r.accountCurrency,
      archived: r.accountArchivedAt !== null,
    },
    category: r.categoryId
      ? {
          id: r.categoryId,
          name: r.categoryName ?? "",
          kind: r.categoryKind as CategoryKindValue,
          color: r.categoryColor,
          icon: r.categoryIcon,
          archived: r.categoryArchivedAt !== null,
        }
      : null,
    transferGroupId: r.transferGroupId,
    transferDirection: r.transferDirection as TransferDirectionValue | null,
    counterpart:
      r.type === "transfer" && r.cpAccountId && r.cpAmountMinor !== null
        ? {
            accountId: r.cpAccountId,
            accountName: r.cpAccountName ?? "",
            currency: r.cpAccountCurrency ?? "",
            archived: r.cpAccountArchivedAt !== null,
            amountMinor: r.cpAmountMinor,
          }
        : null,
    receiptId: r.receiptId ?? null,
    appConverted: r.type === "transfer" && r.appConverted === true,
    reversal: buildReversalInfo({
      id: r.id,
      type: r.type as TransactionTypeValue,
      amountMinor: r.amountMinor,
      occurredAt: r.occurredAt,
      reversalGroupId: r.reversalGroupId,
      refundedMinor: r.reversalRefundedMinor ?? 0,
      rxId: r.rxId,
      rxAmountMinor: r.rxAmountMinor,
      rxOccurredAt: r.rxOccurredAt,
    }),
  };
}

export async function listTransactionRows(
  userId: string,
  filters: TransactionFilters,
  cursor: TransactionCursor | null,
): Promise<{ rows: TransactionRow[]; nextCursor: TransactionCursor | null }> {
  const all = await listTransactionsQuery(userId, filters, cursor);
  const hasMore = all.length > TRANSACTIONS_PAGE_SIZE;
  const rows = all.slice(0, TRANSACTIONS_PAGE_SIZE);
  const last = rows[rows.length - 1];
  const nextCursor = hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null;
  return { rows, nextCursor };
}

export async function listTransactions(
  userId: string,
  filters: TransactionFilters,
  cursor: TransactionCursor | null,
): Promise<{ items: TransactionListItem[]; nextCursor: TransactionCursor | null }> {
  const { rows, nextCursor } = await listTransactionRows(userId, filters, cursor);
  return { items: rows.map(toTransactionListItem), nextCursor };
}

/** Los `limit` movimientos más recientes (una fila por transferencia), sin filtros. */
export async function listRecentTransactions(
  userId: string,
  limit: number,
): Promise<TransactionListItem[]> {
  const rows = await listTransactionsQuery(userId, {}, null, limit);
  return rows.map(toTransactionListItem);
}

/** Movimientos del rango (ambas patas de transferencias), en orden cronológico. Pide EXPORT_MAX_ROWS + 1. */
export async function listTransactionsForExport(
  userId: string,
  range: PeriodRange,
): Promise<ExportRow[]> {
  const rows = await getDb()
    .select({
      occurredAt: transactions.occurredAt,
      accountName: accounts.name,
      currency: accounts.currency,
      type: transactions.type,
      transferDirection: transactions.transferDirection,
      amountMinor: transactions.amountMinor,
      categoryName: categories.name,
      note: transactions.note,
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .leftJoin(
      categories,
      and(eq(categories.id, transactions.categoryId), eq(categories.userId, userId)),
    )
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.duplicateOf),
        gte(transactions.occurredAt, range.start),
        lte(transactions.occurredAt, range.end),
      ),
    )
    .orderBy(
      asc(transactions.occurredAt),
      sql`coalesce(${transactions.transferGroupId}, ${transactions.id})`,
      sql`${transactions.transferDirection} asc nulls first`,
    )
    .limit(EXPORT_MAX_ROWS + 1);
  return rows.map((r) => ({
    occurredAt: r.occurredAt,
    accountName: r.accountName,
    currency: r.currency,
    type: r.type as TransactionTypeValue,
    transferDirection: r.transferDirection as TransferDirectionValue | null,
    amountMinor: r.amountMinor,
    categoryName: r.categoryName,
    note: r.note,
  }));
}

export function insertTransactionSql(userId: string, input: TransactionInput): SQL {
  return sql`
    insert into transactions (user_id, account_id, category_id, type, amount_minor, occurred_at, note)
    select ${userId}::uuid, accounts.id, categories.id, ${input.type}::transaction_type,
           ${input.amountMinor}::bigint, ${input.occurredAt}::date, ${input.note}
    from accounts, categories
    where accounts.id = ${input.accountId}::uuid
      and accounts.user_id = ${userId}::uuid
      and accounts.archived_at is null
      and accounts.currency = ${input.currency}
      and categories.id = ${input.categoryId}::uuid
      and categories.user_id = ${userId}::uuid
      and categories.archived_at is null
      and categories.kind = ${input.type}::category_kind
    for share of accounts, categories
    returning transactions.id`;
}

export function updateTransactionSql(userId: string, id: string, input: TransactionInput): SQL {
  return sql`
    with refs as (
      select cur.id as tx_id
      from transactions cur, accounts, categories
      where cur.id = ${id}::uuid
        and cur.user_id = ${userId}::uuid
        and cur.type in ('income', 'expense')
        and accounts.id = ${input.accountId}::uuid
        and accounts.user_id = ${userId}::uuid
        and accounts.currency = ${input.currency}
        and (accounts.archived_at is null or accounts.id = cur.account_id)
        and categories.id = ${input.categoryId}::uuid
        and categories.user_id = ${userId}::uuid
        and categories.kind = ${input.type}::category_kind
        and (categories.archived_at is null or categories.id = cur.category_id)
        and (cur.reversal_group_id is null or (accounts.id = cur.account_id
             and ${input.type}::transaction_type = cur.type
             and ${input.amountMinor}::bigint = cur.amount_minor
             and ${input.occurredAt}::date = cur.occurred_at))
      for share of accounts, categories
    )
    update transactions
    set account_id = ${input.accountId}::uuid, category_id = ${input.categoryId}::uuid,
        type = ${input.type}::transaction_type, amount_minor = ${input.amountMinor}::bigint,
        occurred_at = ${input.occurredAt}::date, note = ${input.note}, updated_at = now(),
        suggested_category_id = null, suggestion_confidence = null, suggestion_reason = null,
        suggestion_flag = null
    from refs
    where transactions.id = refs.tx_id and transactions.user_id = ${userId}::uuid
    returning transactions.id`;
}

export function deleteTransactionQuery(userId: string, id: string) {
  return getDb()
    .delete(transactions)
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
        isNull(transactions.reversalGroupId),
      ),
    )
    .returning({ id: transactions.id });
}

// Solo se llama cuando la escritura devolvió 0 filas, para dar un mensaje específico.
export async function diagnoseTransaction(
  userId: string,
  input: TransactionInput,
  txId?: string,
): Promise<TransactionFailureReason> {
  const db = getDb();
  const [cur, accRows, catRows] = await Promise.all([
    txId
      ? db
          .select({
            accountId: transactions.accountId,
            categoryId: transactions.categoryId,
            type: transactions.type,
            amountMinor: transactions.amountMinor,
            occurredAt: transactions.occurredAt,
            reversalGroupId: transactions.reversalGroupId,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.id, txId),
              eq(transactions.userId, userId),
              inArray(transactions.type, ["income", "expense"]),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    db
      .select({ id: accounts.id, archivedAt: accounts.archivedAt, currency: accounts.currency })
      .from(accounts)
      .where(and(eq(accounts.id, input.accountId), eq(accounts.userId, userId)))
      .limit(1),
    db
      .select({ id: categories.id, kind: categories.kind, archivedAt: categories.archivedAt })
      .from(categories)
      .where(and(eq(categories.id, input.categoryId), eq(categories.userId, userId)))
      .limit(1),
  ]);
  const current = cur[0];
  const acc = accRows[0];
  const cat = catRows[0];
  if (txId && !current) return "not_found";
  if (
    current &&
    current.reversalGroupId !== null &&
    (current.accountId !== input.accountId ||
      current.type !== input.type ||
      current.amountMinor !== input.amountMinor ||
      current.occurredAt !== input.occurredAt)
  ) {
    return "reversal_locked";
  }
  if (!acc) return "account_invalid";
  if (acc.archivedAt !== null && (!current || current.accountId !== input.accountId)) {
    return "account_archived";
  }
  if (acc.currency !== input.currency) return "currency_changed";
  if (!cat) return "category_invalid";
  if (cat.kind !== input.type) return "category_kind_mismatch";
  if (cat.archivedAt !== null && (!current || current.categoryId !== input.categoryId)) {
    return "category_archived";
  }
  return "conflict";
}

export async function getAccountCurrency(
  userId: string,
  accountId: string,
): Promise<CurrencyCode | null> {
  const [acc] = await getAccountQuery(userId, accountId);
  return acc && isCurrencyCode(acc.currency) ? acc.currency : null;
}

export async function createTransaction(
  userId: string,
  input: TransactionInput,
): Promise<TransactionMutationResult> {
  const res = await getDb().execute(insertTransactionSql(userId, input));
  if ((res.rows as { id: string }[]).length === 1) return { ok: true };
  return { ok: false, reason: await diagnoseTransaction(userId, input) };
}

export async function updateTransaction(
  userId: string,
  id: string,
  input: TransactionInput,
): Promise<TransactionMutationResult> {
  const res = await getDb().execute(updateTransactionSql(userId, id, input));
  if ((res.rows as { id: string }[]).length === 1) return { ok: true };
  return { ok: false, reason: await diagnoseTransaction(userId, input, id) };
}

export async function deleteTransaction(
  userId: string,
  id: string,
): Promise<TransactionMutationResult> {
  const rows = await deleteTransactionQuery(userId, id);
  if (rows.length === 1) return { ok: true };
  const [locked] = await getDb()
    .select({ reversalGroupId: transactions.reversalGroupId })
    .from(transactions)
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
      ),
    )
    .limit(1);
  if (locked && locked.reversalGroupId !== null) return { ok: false, reason: "reversal_locked" };
  return { ok: false, reason: "not_found" };
}
