import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { fxHistorySql } from "../db/fx-history-sql";
import { notDuplicateSql } from "../db/duplicate-sql";
import type { BankImportAccountRow, BankImportWrite } from "../lib/bank-import";
import { DEFAULT_CATEGORY_COLOR } from "../lib/categories";
import { addDays } from "../lib/periods";
import { BANK_SYNC_SOURCE_PREFIX } from "../lib/transaction-source";
import {
  UNCATEGORIZED_CATEGORY_ICON,
  type CategoryRef,
  type HistoryRow,
} from "../lib/sync-engine/categorize";
import { windowTxsRange } from "../lib/sync-engine/engine";
import type { ExistingTx } from "../lib/sync-engine/engine";
import { FX_HISTORY_DAYS, mapFxHistoryRow } from "../lib/sync-engine/fx";
import type { FxHistory } from "../lib/sync-engine/fx";
import {
  FOREIGN_KEY_VIOLATION,
  INVALID_TEXT_REPRESENTATION,
  UNIQUE_VIOLATION,
  pgErrorCode,
} from "./pg-errors";

/*
 * Importador web de formatos de banco (BS-12). Mismo contrato (`SyncPlan`) que la CLI de bank-sync,
 * pero sobre neon-http: lecturas parametrizadas (todas filtradas por user_id) y UNA sentencia CTE de
 * escritura atómica con guard y aserción de integridad. Cada consulta es un SQL builder exportado más un
 * mapper puro, para poder ejecutarlos contra un Postgres local con otro driver.
 */

const BANK_SYNC_LIKE = `${BANK_SYNC_SOURCE_PREFIX}%`;

/** neon-http devuelve `{ rows }`; postgres-js devuelve el array. */
export function rowsOf(res: unknown): Record<string, unknown>[] {
  return (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as Record<string, unknown>[];
}

/* ----------------------------------------- Lecturas ---------------------------------------- */

export function bankAccountsSql(userId: string, provider: string, externalRef: string): SQL {
  return sql`
    select a.id, a.name, a.type::text as type, a.currency, a.archived_at is not null as archived,
           (l.id is not null) as linked
    from accounts a
    left join account_links l on l.account_id = a.id and l.user_id = ${userId}::uuid
      and l.provider = ${provider} and l.external_ref = ${externalRef}
    where a.user_id = ${userId}::uuid`;
}

export function bankCategoriesSql(userId: string): SQL {
  return sql`
    select id, name, kind::text as kind, archived_at is not null as archived
    from categories where user_id = ${userId}::uuid`;
}

export function bankHistorySql(userId: string): SQL {
  return sql`
    select t.note, t.type::text as type, t.category_id, count(*)::int as count, max(t.occurred_at)::text as last_at
    from transactions t
    join categories c on c.id = t.category_id and c.user_id = ${userId}::uuid and c.archived_at is null
    where t.user_id = ${userId}::uuid and t.type in ('income', 'expense') and t.note is not null
    group by t.note, t.type, t.category_id`;
}

export function bankExistingKeysSql(userId: string, externalIds: string[]): SQL {
  return sql`
    select account_id, external_id from transactions
    where user_id = ${userId}::uuid
      and external_id in (select jsonb_array_elements_text(${JSON.stringify(externalIds)}::jsonb))`;
}

export function bankWindowSql(userId: string, from: string, to: string): SQL {
  return sql`
    select t.id, t.account_id, a.name as account_name, a.currency as account_currency, a.type::text as account_type, t.type::text as type,
           t.transfer_direction::text as transfer_direction, t.amount_minor::text as amount_minor,
           t.occurred_at::text as occurred_at, t.external_id, t.source, t.note,
           coalesce(t.source like ${BANK_SYNC_LIKE} and i.file_name like ${BANK_SYNC_LIKE}, false) as created_by_bank_sync,
           (t.reversal_group_id is not null) as reversed
    from transactions t
    join accounts a on a.id = t.account_id and a.user_id = ${userId}::uuid
    left join imports i on i.id = t.import_id and i.user_id = ${userId}::uuid
    where t.user_id = ${userId}::uuid and t.occurred_at between ${from}::date and ${to}::date
      and ${notDuplicateSql("t")}`;
}

export function mapAccountRow(r: Record<string, unknown>): BankImportAccountRow {
  return {
    id: String(r.id),
    name: String(r.name),
    type: String(r.type) as BankImportAccountRow["type"],
    currency: String(r.currency),
    archived: r.archived === true,
    linked: r.linked === true,
  };
}

export function mapCategoryRow(r: Record<string, unknown>): CategoryRef {
  return {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind === "income" ? "income" : "expense",
    archived: r.archived === true,
  };
}

export function mapHistoryRow(r: Record<string, unknown>): HistoryRow | null {
  if (r.note === null || r.note === undefined || r.category_id === null || r.category_id === undefined) {
    return null;
  }
  return {
    note: String(r.note),
    type: r.type === "income" ? "income" : "expense",
    categoryId: String(r.category_id),
    count: Number(r.count),
    lastAt: String(r.last_at),
  };
}

export function mapWindowRow(r: Record<string, unknown>): ExistingTx {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    accountCurrency: String(r.account_currency),
    accountType: (r.account_type ?? undefined) as ExistingTx["accountType"],
    type: r.type as ExistingTx["type"],
    transferDirection: (r.transfer_direction ?? null) as ExistingTx["transferDirection"],
    amountMinor: Number(r.amount_minor),
    occurredAt: String(r.occurred_at),
    externalId: r.external_id === null || r.external_id === undefined ? null : String(r.external_id),
    source: r.source === null || r.source === undefined ? null : String(r.source),
    note: r.note === null || r.note === undefined ? null : String(r.note),
    createdByBankSync: r.created_by_bank_sync === true,
    reversed: r.reversed === true,
  };
}

export type BankImportData = {
  accounts: BankImportAccountRow[];
  categories: CategoryRef[];
  history: HistoryRow[];
  existingKeys: Set<string>;
  windowTxs: ExistingTx[];
  fxHistory: FxHistory;
};

/** Una sola ronda en paralelo (6 consultas, todas filtradas por user_id). */
export async function loadBankImportData(
  userId: string,
  q: { provider: string; externalRef: string; externalIds: string[]; from: string; to: string },
): Promise<BankImportData> {
  const db = getDb();
  const win = windowTxsRange({ from: q.from, to: q.to });
  const [accountsRes, categoriesRes, historyRes, keysRes, windowRes, fxRes] = await Promise.all([
    db.execute(bankAccountsSql(userId, q.provider, q.externalRef)),
    db.execute(bankCategoriesSql(userId)),
    db.execute(bankHistorySql(userId)),
    db.execute(bankExistingKeysSql(userId, q.externalIds)),
    db.execute(bankWindowSql(userId, win.from, win.to)),
    db.execute(fxHistorySql(userId, addDays(q.to, -FX_HISTORY_DAYS), q.to)),
  ]);
  return {
    accounts: rowsOf(accountsRes).map(mapAccountRow),
    categories: rowsOf(categoriesRes).map(mapCategoryRow),
    history: rowsOf(historyRes).flatMap((r) => {
      const h = mapHistoryRow(r);
      return h ? [h] : [];
    }),
    existingKeys: new Set(rowsOf(keysRes).map((r) => `${String(r.account_id)}|${String(r.external_id)}`)),
    windowTxs: rowsOf(windowRes).map(mapWindowRow),
    fxHistory: rowsOf(fxRes).flatMap((r) => {
      const e = mapFxHistoryRow(r);
      return e ? [e] : [];
    }),
  };
}

/* ----------------------------------------- Escritura --------------------------------------- */

export type BankImportSqlInput = BankImportWrite & {
  accountId: string;
  currency: string;
  fileName: string;
  provider: string;
  externalRef: string;
  source: string;
  /** Saldo de la fila más reciente del archivo (#116); null si no hay. */
  balanceSnapshot: { asOf: string; balanceMinor: number } | null;
};

export function bankImportSql(userId: string, input: BankImportSqlInput): SQL {
  const { creates, links, conversions, newCategories, rowCount, accountId, currency } = input;
  const { fileName, provider, externalRef, source, balanceSnapshot } = input;
  const hasSnap = balanceSnapshot !== null;
  const snapAsOf = balanceSnapshot?.asOf ?? "1970-01-01";
  const snapBalance = String(balanceSnapshot?.balanceMinor ?? 0);
  return sql`
    with
    c as (select * from jsonb_to_recordset(${JSON.stringify(creates)}::jsonb) as c(
          type transaction_type, amount_minor bigint, occurred_at date, note text,
          external_id text, category_id uuid, new_category boolean)),
    l as (select * from jsonb_to_recordset(${JSON.stringify(links)}::jsonb) as l(
          transaction_id uuid, amount_minor bigint, external_id text)),
    v as (select * from jsonb_to_recordset(${JSON.stringify(conversions)}::jsonb) as v(
          transaction_id uuid, account_id uuid, type transaction_type, amount_minor bigint,
          new_amount_minor bigint, new_direction transfer_direction, external_id text, group_id uuid)),
    new_cat_input as (select * from jsonb_to_recordset(${JSON.stringify(newCategories)}::jsonb) as n(
          id uuid, name text, kind category_kind)),
    acc_ok as (
      select a.id from accounts a
      where a.id = ${accountId}::uuid and a.user_id = ${userId}::uuid and a.archived_at is null
        and a.currency = ${currency}
      for share of a),
    cat_ok as (
      select k.id, k.kind from categories k
      where k.user_id = ${userId}::uuid and k.archived_at is null
        and exists (select 1 from c where c.category_id = k.id and not c.new_category)
      for share of k),
    link_ok as (
      select t.id from transactions t join l on l.transaction_id = t.id
      where t.user_id = ${userId}::uuid and t.account_id = ${accountId}::uuid
        and t.external_id is null and t.amount_minor = l.amount_minor
      for update of t),
    conv_ok as (
      select t.id from transactions t join v on v.transaction_id = t.id
      where t.user_id = ${userId}::uuid and t.account_id = v.account_id and t.type = v.type
        and t.amount_minor = v.amount_minor and t.transfer_group_id is null
        and t.reversal_group_id is null and ${notDuplicateSql("t")}
        and t.converted_by_import_id is null and t.source like ${BANK_SYNC_LIKE}
        and exists (select 1 from imports i where i.id = t.import_id and i.user_id = ${userId}::uuid
                    and i.file_name like ${BANK_SYNC_LIKE})
      for update of t),
    guard as (
      select 1 as ok
      where exists (select 1 from acc_ok)
        and (select count(*) from link_ok) = (select count(*) from l)
        and (select count(*) from conv_ok) = (select count(*) from v)
        and not exists (
          select 1 from c
          left join cat_ok k on k.id = c.category_id and k.kind::text = c.type::text
          left join new_cat_input n on n.id = c.category_id and n.kind::text = c.type::text
          where (c.new_category and n.id is null) or (not c.new_category and k.id is null))),
    imp as (
      insert into imports (user_id, file_name, row_count)
      select ${userId}::uuid, ${fileName}::text, ${rowCount}::int from guard where ${rowCount}::int > 0
      returning id),
    link_upsert as (
      insert into account_links (user_id, account_id, provider, external_ref)
      select ${userId}::uuid, ${accountId}::uuid, ${provider}::text, ${externalRef}::text from guard
      on conflict (user_id, provider, external_ref) do update set account_id = excluded.account_id
      returning id),
    snap as (
      insert into account_balance_snapshots (user_id, account_id, as_of, balance_minor, source)
      select ${userId}::uuid, ${accountId}::uuid, ${snapAsOf}::date, ${snapBalance}::bigint, ${source}::text
      from guard where ${hasSnap}::boolean
      on conflict (account_id, as_of, source) do update
        set balance_minor = excluded.balance_minor, created_at = now()
      returning id),
    new_cats as (
      insert into categories (id, user_id, name, kind, color, icon)
      select n.id, ${userId}::uuid, n.name, n.kind, ${DEFAULT_CATEGORY_COLOR}::text, ${UNCATEGORIZED_CATEGORY_ICON}::text
      from new_cat_input n cross join guard
      returning id),
    upd_links as (
      update transactions t
      set external_id = l.external_id, source = ${source}::text, updated_at = now()
      from l cross join guard
      where t.id = l.transaction_id and t.user_id = ${userId}::uuid and t.account_id = ${accountId}::uuid
        and t.external_id is null and t.amount_minor = l.amount_minor
      returning t.id),
    conv_upd as (
      update transactions t
      set type = 'transfer', category_id = null, pre_conversion_category_id = t.category_id,
          transfer_group_id = v.group_id,
          transfer_direction = (case when v.new_direction = 'in' then 'out' else 'in' end)::transfer_direction,
          converted_by_import_id = imp.id, updated_at = now()
      from v cross join imp
      where t.id = v.transaction_id and t.user_id = ${userId}::uuid and t.account_id = v.account_id
        and t.type = v.type and t.amount_minor = v.amount_minor and t.transfer_group_id is null
        and t.reversal_group_id is null and ${notDuplicateSql("t")}
        and t.converted_by_import_id is null and t.source like ${BANK_SYNC_LIKE}
      returning t.id, t.occurred_at, t.note, v.group_id, v.new_direction, v.new_amount_minor, v.external_id),
    ins as (
      insert into transactions (user_id, account_id, category_id, type, amount_minor, occurred_at, note,
                                transfer_group_id, transfer_direction, external_id, source, import_id)
      select ${userId}::uuid, ${accountId}::uuid, c.category_id, c.type, c.amount_minor, c.occurred_at, c.note,
             null, null, c.external_id, ${source}::text, imp.id
      from c cross join imp
      union all
      select ${userId}::uuid, ${accountId}::uuid, null, 'transfer', cu.new_amount_minor, cu.occurred_at, cu.note,
             cu.group_id, cu.new_direction, cu.external_id, ${source}::text, imp.id
      from conv_upd cu cross join imp
      returning id)
    select (select id from imp) as import_id,
           exists (select 1 from guard) as guard_ok,
           (select count(*) from upd_links)::int as linked,
           (select count(*) from conv_upd)::int as converted,
           (select count(*) from ins)::int as inserted,
           (select count(*) from new_cats)::int as categories_created,
           (select count(*) from snap)::int as snapshots,
           ('0' || case when not exists (select 1 from guard)
                          or ((select count(*) from upd_links) = ${links.length}
                              and (select count(*) from conv_upd) = ${conversions.length}
                              and (select count(*) from ins) = ${creates.length + conversions.length})
                        then '' else 'x' end)::int as integrity`;
}

export type ExecuteBankImportResult =
  | {
      ok: true;
      importId: string | null;
      created: number;
      linked: number;
      converted: number;
      categoriesCreated: number;
    }
  | { ok: false; reason: "conflict" };

export async function executeBankImport(
  userId: string,
  input: BankImportSqlInput,
): Promise<ExecuteBankImportResult> {
  let row: Record<string, unknown> | undefined;
  try {
    row = rowsOf(await getDb().execute(bankImportSql(userId, input)))[0];
  } catch (e) {
    const code = pgErrorCode(e);
    if (
      code === UNIQUE_VIOLATION ||
      code === FOREIGN_KEY_VIOLATION ||
      code === INVALID_TEXT_REPRESENTATION
    ) {
      return { ok: false, reason: "conflict" };
    }
    throw e;
  }
  if (!row || row.guard_ok !== true) return { ok: false, reason: "conflict" };
  return {
    ok: true,
    importId: row.import_id === null || row.import_id === undefined ? null : String(row.import_id),
    created: input.creates.length,
    linked: Number(row.linked),
    converted: Number(row.converted),
    categoriesCreated: Number(row.categories_created),
  };
}
