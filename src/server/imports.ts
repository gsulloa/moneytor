import "server-only";
import { desc, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, imports } from "../db/schema";
import { DEFAULT_CATEGORY_COLOR, DEFAULT_CATEGORY_ICON, type CategoryKindValue } from "../lib/categories";
import {
  IMPORT_RECENT_LIMIT,
  type ImportAccountRef,
  type ImportCategoryRef,
  type ImportLeg,
  type ImportType,
  type ResolvedImportRow,
} from "../lib/import";
import { isCurrencyCode } from "../lib/money";
import { listCategories } from "./categories";
import { FOREIGN_KEY_VIOLATION, UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";

/*
 * Importación masiva desde Excel/CSV (MT-11). Diseño:
 *
 * - Atomicidad: UNA sola sentencia SQL (CTE) con el lote como `jsonb`. El driver neon-http no
 *   tiene transacciones interactivas y `db.batch` no sirve (un INSERT ... SELECT sin filas no
 *   falla y dejaría datos a medias; ver transfers.ts). Todas las escrituras (`imports`, categorías
 *   nuevas, movimientos con ambas patas de cada transferencia) cuelgan de la CTE `imp`, que solo
 *   inserta si `guard` confirma que TODAS las cuentas/categorías referenciadas son del usuario,
 *   están activas y tienen la moneda/tipo esperado (`FOR SHARE`). Si el guard falla, `imp` queda
 *   vacía y no se escribe nada (`import_id` NULL); cualquier error de constraint aborta todo.
 *   5 parámetros, sin una consulta por fila. Las FK hacia categorías insertadas en la misma
 *   sentencia se validan al final de la sentencia, por eso funcionan.
 * - El servidor nunca confía en ids del cliente: el cliente envía nombres; aquí se resuelven contra
 *   las cuentas/categorías del usuario (`listImportRefs`) y el guard SQL lo vuelve a comprobar.
 * - Duplicados: fecha + cuenta (en transferencias, la de origen) + tipo + monto (el enviado) + nota
 *   (null = ""). Una consulta (`jsonb_to_recordset` + `EXISTS`, filtrada por user_id).
 * - Deshacer: UNA sola sentencia (CTE) con ownership. Restaura las patas que esta importación
 *   convirtió en transferencia (D9 de bank-sync: `converted_by_import_id`), bloquea si filas de esta
 *   importación fueron convertidas por otra posterior, y borra la importación; la FK
 *   `transactions.import_id ON DELETE CASCADE` borra ambas patas de cada transferencia (las patas no
 *   se referencian entre sí).
 */

export type { ImportAccountRef, ImportCategoryRef };

export async function listImportRefs(
  userId: string,
): Promise<{ accounts: ImportAccountRef[]; categories: ImportCategoryRef[] }> {
  const [accountRows, categoryRows] = await Promise.all([
    getDb()
      .select({
        id: accounts.id,
        name: accounts.name,
        currency: accounts.currency,
        archivedAt: accounts.archivedAt,
      })
      .from(accounts)
      .where(eq(accounts.userId, userId)),
    listCategories(userId),
  ]);
  const accountRefs: ImportAccountRef[] = [];
  for (const a of accountRows) {
    if (!isCurrencyCode(a.currency)) continue;
    accountRefs.push({ id: a.id, name: a.name, currency: a.currency, archived: a.archivedAt !== null });
  }
  return {
    accounts: accountRefs,
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind as CategoryKindValue,
      archived: c.archivedAt !== null,
    })),
  };
}

export function listRecentImportsQuery(userId: string, limit: number = IMPORT_RECENT_LIMIT) {
  return getDb()
    .select({
      id: imports.id,
      fileName: imports.fileName,
      rowCount: imports.rowCount,
      createdAt: imports.createdAt,
    })
    .from(imports)
    .where(eq(imports.userId, userId))
    .orderBy(desc(imports.createdAt), desc(imports.id))
    .limit(limit);
}

export type RecentImport = { id: string; fileName: string; rowCount: number; createdAt: string };

export async function listRecentImports(userId: string): Promise<RecentImport[]> {
  const rows = await listRecentImportsQuery(userId);
  return rows.map((r) => ({
    id: r.id,
    fileName: r.fileName,
    rowCount: r.rowCount,
    createdAt: r.createdAt.toISOString(),
  }));
}

export type DuplicateKey = {
  i: number;
  account_id: string;
  type: ImportType;
  amount_minor: number;
  occurred_at: string;
  note: string | null;
};

export function duplicatesSql(userId: string, keys: DuplicateKey[]): SQL {
  return sql`
    select k.i
    from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb)
         as k(i int, account_id uuid, type transaction_type, amount_minor bigint, occurred_at date, note text)
    where exists (
      select 1 from transactions t
      where t.user_id = ${userId}::uuid
        and t.account_id = k.account_id and t.occurred_at = k.occurred_at
        and t.type = k.type and t.amount_minor = k.amount_minor
        and coalesce(t.note, '') = coalesce(k.note, '')
        and (t.type <> 'transfer' or t.transfer_direction = 'out')
    )`;
}

/** Líneas (`i = line`) cuyas claves ya existen en la DB del usuario. Una sola consulta. */
export async function findDuplicateLines(
  userId: string,
  rows: ResolvedImportRow[],
): Promise<Set<number>> {
  const keys: DuplicateKey[] = [];
  for (const r of rows) {
    if (r.errors.length > 0 || !r.account) continue;
    keys.push({
      i: r.line,
      account_id: r.account.id,
      type: r.payload.type,
      amount_minor: r.payload.amountMinor,
      occurred_at: r.payload.date,
      note: r.payload.note,
    });
  }
  if (keys.length === 0) return new Set();
  const res = await getDb().execute(duplicatesSql(userId, keys));
  return new Set((res.rows as { i: number }[]).map((r) => Number(r.i)));
}

export type ImportSqlInput = {
  fileName: string;
  rowCount: number;
  legs: ImportLeg[];
  newCategories: { id: string; name: string; kind: CategoryKindValue }[];
};

export function importSql(userId: string, input: ImportSqlInput): SQL {
  return sql`
    with legs as (
      select * from jsonb_to_recordset(${JSON.stringify(input.legs)}::jsonb) as l(
        account_id uuid, currency text, category_id uuid, new_category boolean,
        type transaction_type, direction transfer_direction, amount_minor bigint,
        occurred_at date, note text, group_id uuid)
    ),
    new_cat_input as (
      select * from jsonb_to_recordset(${JSON.stringify(input.newCategories)}::jsonb) as c(id uuid, name text, kind category_kind)
    ),
    acc_ok as (
      select a.id, a.currency from accounts a
      where a.user_id = ${userId}::uuid and a.archived_at is null
        and exists (select 1 from legs l where l.account_id = a.id)
      for share of a
    ),
    cat_ok as (
      select c.id, c.kind from categories c
      where c.user_id = ${userId}::uuid and c.archived_at is null
        and exists (select 1 from legs l where l.category_id = c.id and not l.new_category)
      for share of c
    ),
    guard as (
      select 1 as ok
      where not exists (
        select 1 from legs l
        left join acc_ok a on a.id = l.account_id and a.currency = l.currency
        left join cat_ok c on c.id = l.category_id and c.kind::text = l.type::text
        left join new_cat_input n on n.id = l.category_id and n.kind::text = l.type::text
        where a.id is null
           or (l.type <> 'transfer' and l.new_category and n.id is null)
           or (l.type <> 'transfer' and not l.new_category and c.id is null)
      )
    ),
    imp as (
      insert into imports (user_id, file_name, row_count)
      select ${userId}::uuid, ${input.fileName}::text, ${input.rowCount}::int from guard
      returning id
    ),
    new_cats as (
      insert into categories (id, user_id, name, kind, color, icon)
      select n.id, ${userId}::uuid, n.name, n.kind, ${DEFAULT_CATEGORY_COLOR}::text, ${DEFAULT_CATEGORY_ICON}::text
      from new_cat_input n cross join imp
      returning id
    ),
    ins as (
      insert into transactions (user_id, account_id, category_id, type, amount_minor, occurred_at, note,
                                transfer_group_id, transfer_direction, import_id)
      select ${userId}::uuid, l.account_id, l.category_id, l.type, l.amount_minor, l.occurred_at, l.note,
             l.group_id, l.direction, imp.id
      from legs l cross join imp
      returning id
    )
    select (select id from imp) as import_id,
           (select count(*) from new_cats)::int as categories_created,
           (select count(*) from ins)::int as transactions_inserted`;
}

export type ExecuteImportResult =
  | { ok: true; importId: string; transactions: number; categories: number }
  | { ok: false; reason: "conflict" | "duplicate_category" };

export async function executeImport(
  userId: string,
  input: ImportSqlInput,
): Promise<ExecuteImportResult> {
  let rows: { import_id: string | null; categories_created: number; transactions_inserted: number }[];
  try {
    const res = await getDb().execute(importSql(userId, input));
    rows = res.rows as typeof rows;
  } catch (e) {
    const code = pgErrorCode(e);
    if (code === UNIQUE_VIOLATION) return { ok: false, reason: "duplicate_category" };
    if (code === FOREIGN_KEY_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  const row = rows[0];
  if (!row || row.import_id === null) return { ok: false, reason: "conflict" };
  if (Number(row.transactions_inserted) !== input.legs.length) {
    throw new Error("La importación insertó un número inesperado de movimientos.");
  }
  return {
    ok: true,
    importId: row.import_id,
    transactions: Number(row.transactions_inserted),
    categories: Number(row.categories_created),
  };
}

export function undoImportSql(userId: string, importId: string): SQL {
  return sql`
    with target as (
      select i.id from imports i
      where i.id = ${importId}::uuid and i.user_id = ${userId}::uuid
    ),
    blocker as (
      select c.file_name, c.created_at
      from transactions t
      join target on t.import_id = target.id
      join imports c on c.id = t.converted_by_import_id and c.user_id = ${userId}::uuid
      where t.user_id = ${userId}::uuid and t.converted_by_import_id <> target.id
      order by c.created_at desc
      limit 1
    ),
    app_blocker as (
      select t.id from transactions t join target on t.import_id = target.id
      where t.user_id = ${userId}::uuid and t.app_converted_at is not null
      limit 1
    ),
    restored as (
      update transactions t
      set type = case when t.transfer_direction = 'out' then 'expense'::transaction_type else 'income'::transaction_type end,
          category_id = t.pre_conversion_category_id,
          transfer_group_id = null, transfer_direction = null,
          converted_by_import_id = null, pre_conversion_category_id = null,
          updated_at = now()
      from target
      where t.user_id = ${userId}::uuid
        and t.converted_by_import_id = target.id
        and t.type = 'transfer'
        and t.import_id is distinct from target.id
        and not exists (select 1 from blocker)
        and not exists (select 1 from app_blocker)
      returning t.id
    ),
    deleted as (
      delete from imports i using target
      where i.id = target.id and i.user_id = ${userId}::uuid and not exists (select 1 from blocker)
        and not exists (select 1 from app_blocker)
      returning i.id
    )
    select (select count(*) from target)::int as found,
           (select count(*) from deleted)::int as deleted,
           (select count(*) from restored)::int as restored,
           (select file_name from blocker) as blocked_by_file_name,
           (select created_at from blocker) as blocked_by_created_at,
           (select count(*) from app_blocker)::int as blocked_by_app_conversion`;
}

export type DeleteImportResult =
  | { ok: true; restored: number }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "blocked"; blockedBy: { fileName: string; createdAt: string } }
  | { ok: false; reason: "blocked_app_conversion" }; // #89: filas convertidas desde la app

export async function deleteImport(userId: string, importId: string): Promise<DeleteImportResult> {
  const res = await getDb().execute(undoImportSql(userId, importId));
  const row = res.rows[0] as
    | {
        found: number;
        deleted: number;
        restored: number;
        blocked_by_file_name: string | null;
        blocked_by_created_at: string | Date | null;
        blocked_by_app_conversion: number;
      }
    | undefined;
  if (!row || Number(row.found) === 0) return { ok: false, reason: "not_found" };
  if (row.blocked_by_file_name !== null && row.blocked_by_created_at !== null) {
    return {
      ok: false,
      reason: "blocked",
      blockedBy: {
        fileName: row.blocked_by_file_name,
        createdAt: new Date(row.blocked_by_created_at).toISOString(),
      },
    };
  }
  if (Number(row.blocked_by_app_conversion) > 0) return { ok: false, reason: "blocked_app_conversion" };
  if (Number(row.deleted) === 0) return { ok: false, reason: "not_found" };
  return { ok: true, restored: Number(row.restored) };
}
