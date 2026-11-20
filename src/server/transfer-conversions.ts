import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { notDuplicateSql } from "../db/duplicate-sql";
import { accounts, transactions } from "../db/schema";
import { UNCATEGORIZED_CATEGORY_NAME } from "../lib/sync-engine/categorize";
import { decodeCursor, encodeCursor, type EntryType } from "../lib/transactions";
import {
  CONVERSION_MATCH_DAYS,
  CONVERSION_SEARCH_PAGE_SIZE,
  CONVERSION_SUGGESTIONS_LIMIT,
  annotateCandidate,
  diagnoseCreateConversion,
  diagnosePairConversion,
  rankConversionCandidates,
  type AnnotatedCandidate,
  type ConversionAccount,
  type ConversionCandidate,
  type ConversionFailureReason,
  type ConversionRow,
  type ConversionSearch,
} from "../lib/transfer-conversion";
import { rowsOf } from "./bank-imports";
import { UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";

/*
 * #89: convertir un ingreso/gasto en transferencia EN EL LUGAR (conserva id, cuenta, monto, external_id,
 * source e import_id). Cada escritura es UNA sentencia SQL (neon-http no tiene transacciones interactivas):
 * `refs` valida propiedad, tipo, reverso y monedas; si algo no calza no se escribe nada. La fila marcada con
 * `app_converted_at` nació de la conversión; la pata creada (modo b) queda sin marca. Ver docs/architecture.md.
 */

export type ConversionCandidatesPage = {
  candidates: AnnotatedCandidate[];
  nextCursor: string | null;
};

/** Candidatos para emparejar: sugeridos (±3 días, ≤30) o búsqueda paginada por cursor. Una sola consulta. */
export async function listConversionCandidates(
  userId: string,
  sourceId: string,
  search: ConversionSearch | null,
): Promise<ConversionCandidatesPage> {
  const cursor = search ? decodeCursor(search.cursor) : null;
  const filters: SQL[] = [];
  let limit = CONVERSION_SUGGESTIONS_LIMIT;
  if (search === null) {
    filters.push(
      sql`and c.occurred_at between src.occurred_at - ${CONVERSION_MATCH_DAYS}::int and src.occurred_at + ${CONVERSION_MATCH_DAYS}::int`,
    );
  } else {
    limit = CONVERSION_SEARCH_PAGE_SIZE + 1;
    if (search.accountId) filters.push(sql`and c.account_id = ${search.accountId}::uuid`);
    if (search.from) filters.push(sql`and c.occurred_at >= ${search.from}::date`);
    if (search.to) filters.push(sql`and c.occurred_at <= ${search.to}::date`);
    if (search.q) {
      filters.push(sql`and position(lower(${search.q}) in lower(coalesce(c.note, ''))) > 0`);
    }
    if (cursor) {
      filters.push(sql`and (c.occurred_at, c.id) < (${cursor.occurredAt}::date, ${cursor.id}::uuid)`);
    }
  }
  const res = await getDb().execute(sql`
    with src as (
      select s.id, s.type, s.account_id, s.amount_minor, s.occurred_at, sa.currency
      from transactions s
      join accounts sa on sa.id = s.account_id and sa.user_id = ${userId}::uuid
      where s.id = ${sourceId}::uuid and s.user_id = ${userId}::uuid and s.type in ('income', 'expense')
        and s.transfer_group_id is null and s.reversal_group_id is null and ${notDuplicateSql("s")}
    )
    select c.id::text as id, c.type::text as type, c.amount_minor::text as amount_minor,
           c.occurred_at::text as occurred_at, c.note, c.account_id::text as account_id,
           ca.name as account_name, ca.currency, (ca.archived_at is not null) as account_archived,
           cat.name as category_name,
           src.amount_minor::text as src_amount, src.currency as src_currency, src.occurred_at::text as src_date
    from src
    join transactions c on c.user_id = ${userId}::uuid and c.type in ('income', 'expense') and c.type <> src.type
      and c.transfer_group_id is null and c.reversal_group_id is null and c.account_id <> src.account_id and ${notDuplicateSql("c")}
    join accounts ca on ca.id = c.account_id and ca.user_id = ${userId}::uuid
    left join categories cat on cat.id = c.category_id and cat.user_id = ${userId}::uuid
    where (ca.currency <> src.currency or c.amount_minor = src.amount_minor)
      ${sql.join(filters, sql` `)}
    order by c.occurred_at desc, c.id desc
    limit ${limit}::int`);
  const rows = rowsOf(res);
  if (rows.length === 0) return { candidates: [], nextCursor: null };

  const first = rows[0];
  const source = {
    amountMinor: Number(first.src_amount),
    currency: String(first.src_currency),
    occurredAt: String(first.src_date),
  };
  const mapRow = (r: Record<string, unknown>): ConversionCandidate => ({
    id: String(r.id),
    type: String(r.type) as EntryType,
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    accountArchived: r.account_archived === true,
    currency: String(r.currency),
    amountMinor: Number(r.amount_minor),
    occurredAt: String(r.occurred_at),
    note: r.note === null || r.note === undefined ? null : String(r.note),
    categoryName:
      r.category_name === null || r.category_name === undefined ? null : String(r.category_name),
  });

  if (search === null) {
    return { candidates: rankConversionCandidates(source, rows.map(mapRow)), nextCursor: null };
  }
  const hasMore = rows.length > CONVERSION_SEARCH_PAGE_SIZE;
  const page = rows.slice(0, CONVERSION_SEARCH_PAGE_SIZE).map(mapRow);
  const candidates: AnnotatedCandidate[] = [];
  for (const c of page) {
    const a = annotateCandidate(source, c);
    if (a) candidates.push(a);
  }
  const last = page[page.length - 1];
  return {
    candidates,
    nextCursor: hasMore && last ? encodeCursor({ occurredAt: last.occurredAt, id: last.id }) : null,
  };
}

/** Origen (o contraparte) con su cuenta; null si no existe o no es del usuario. */
export async function getConversionSource(
  userId: string,
  id: string,
): Promise<ConversionRow | null> {
  const [r] = await getDb()
    .select({
      id: transactions.id,
      type: transactions.type,
      accountId: transactions.accountId,
      accountCurrency: accounts.currency,
      amountMinor: transactions.amountMinor,
      transferGroupId: transactions.transferGroupId,
      reversalGroupId: transactions.reversalGroupId,
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .limit(1);
  return r ? { ...r, type: r.type as ConversionRow["type"] } : null;
}

/** Modo (a): convierte las dos filas sueltas en las patas de una transferencia. Devuelve las filas tocadas. */
export function convertPairSql(
  userId: string,
  groupId: string,
  sourceId: string,
  counterpartId: string,
): SQL {
  return sql`
    with refs as (
      select s.id as s_id, c.id as c_id
      from transactions s, transactions c, accounts sa, accounts ca
      where s.id = ${sourceId}::uuid and s.user_id = ${userId}::uuid and s.type in ('income', 'expense')
        and s.transfer_group_id is null and s.reversal_group_id is null and ${notDuplicateSql("s")}
        and c.id = ${counterpartId}::uuid and c.user_id = ${userId}::uuid and c.type in ('income', 'expense')
        and c.transfer_group_id is null and c.reversal_group_id is null and ${notDuplicateSql("c")}
        and c.id <> s.id and c.type <> s.type
        and sa.id = s.account_id and sa.user_id = ${userId}::uuid
        and ca.id = c.account_id and ca.user_id = ${userId}::uuid
        and sa.id <> ca.id
        and (sa.currency <> ca.currency or s.amount_minor = c.amount_minor)
      for update of s, c
      for share of sa, ca
    )
    update transactions t
    set pre_conversion_category_id = t.category_id,
        category_id = null,
        type = 'transfer'::transaction_type,
        transfer_group_id = ${groupId}::uuid,
        transfer_direction = case when t.type = 'expense' then 'out'::transfer_direction else 'in'::transfer_direction end,
        app_converted_at = now(),
        updated_at = now()
    from refs
    where t.id in (refs.s_id, refs.c_id) and t.user_id = ${userId}::uuid
    returning t.id`;
}

export type ConvertCreateInput = {
  sourceId: string;
  accountId: string;
  currency: string;
  amountMinor: number;
  occurredAt: string;
};

/** Modo (b): convierte el origen y crea la otra pata (sin external_id/source/import_id ni marca). */
export function convertCreateSql(
  userId: string,
  groupId: string,
  input: ConvertCreateInput,
  /** #115: si viene, la conversión solo ocurre si calza con esa revisión abierta, que se marca `converted`. */
  review?: { reviewId: string },
): SQL {
  const rvSelect = review ? sql`, rv.id as rv_id` : sql``;
  const rvFrom = review ? sql`, sync_reviews rv` : sql``;
  const rvWhere = review
    ? sql`
        and rv.id = ${review.reviewId}::uuid and rv.user_id = ${userId}::uuid and rv.resolved_at is null
        and rv.account_id = dst.id and rv.currency = dst.currency
        and rv.amount_minor = ${input.amountMinor}::bigint and rv.occurred_at = ${input.occurredAt}::date
        and rv.entry_type <> s.type::text
        and rv.candidate_ids @> jsonb_build_array(s.id::text)`
    : sql``;
  const rvLock = review ? sql`for update of s, rv` : sql`for update of s`;
  const rvCte = review
    ? sql`,
    rsv as (
      update sync_reviews r set resolved_at = now(), resolution = 'converted', updated_at = now()
      from refs cross join ins where r.id = refs.rv_id and r.user_id = ${userId}::uuid
      returning r.id
    )`
    : sql``;
  const rvResolved = review ? sql`, (select count(*) from rsv)::int as resolved` : sql``;
  return sql`
    with refs as (
      select s.id as s_id, s.type as s_type, s.note as s_note, dst.id as dst_id${rvSelect}
      from transactions s, accounts sa, accounts dst${rvFrom}
      where s.id = ${input.sourceId}::uuid and s.user_id = ${userId}::uuid and s.type in ('income', 'expense')
        and s.transfer_group_id is null and s.reversal_group_id is null and ${notDuplicateSql("s")}
        and sa.id = s.account_id and sa.user_id = ${userId}::uuid
        and dst.id = ${input.accountId}::uuid and dst.user_id = ${userId}::uuid and dst.archived_at is null
        and dst.currency = ${input.currency} and dst.id <> sa.id
        and (sa.currency <> dst.currency or s.amount_minor = ${input.amountMinor}::bigint)${rvWhere}
      ${rvLock}
      for share of sa, dst
    ),
    upd as (
      update transactions t
      set pre_conversion_category_id = t.category_id, category_id = null,
          type = 'transfer'::transaction_type, transfer_group_id = ${groupId}::uuid,
          transfer_direction = case when t.type = 'expense' then 'out'::transfer_direction else 'in'::transfer_direction end,
          app_converted_at = now(), updated_at = now()
      from refs
      where t.id = refs.s_id and t.user_id = ${userId}::uuid
      returning t.id
    ),
    ins as (
      insert into transactions (user_id, account_id, type, amount_minor, occurred_at, note, transfer_group_id, transfer_direction)
      select ${userId}::uuid, refs.dst_id, 'transfer'::transaction_type, ${input.amountMinor}::bigint,
             ${input.occurredAt}::date, refs.s_note, ${groupId}::uuid,
             case when refs.s_type = 'expense' then 'in'::transfer_direction else 'out'::transfer_direction end
      from refs cross join upd
      returning id
    )${rvCte}
    select (select count(*) from upd)::int as updated, (select count(*) from ins)::int as inserted${rvResolved}`;
}

export type ConvertInput =
  | { mode: "pair"; sourceId: string; counterpartId: string }
  | ({ mode: "create" } & ConvertCreateInput);

export type ConvertResult =
  | { ok: true; groupId: string }
  | { ok: false; reason: ConversionFailureReason };

export async function diagnoseConversion(
  userId: string,
  input: ConvertInput,
): Promise<ConversionFailureReason> {
  if (input.mode === "pair") {
    const [s, c] = await Promise.all([
      getConversionSource(userId, input.sourceId),
      getConversionSource(userId, input.counterpartId),
    ]);
    return diagnosePairConversion(s ?? undefined, c ?? undefined);
  }
  const [s, accRows] = await Promise.all([
    getConversionSource(userId, input.sourceId),
    getDb()
      .select({ id: accounts.id, currency: accounts.currency, archivedAt: accounts.archivedAt })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.id, input.accountId)))
      .limit(1),
  ]);
  const a = accRows[0];
  const target: ConversionAccount | undefined = a
    ? { id: a.id, currency: a.currency, archived: a.archivedAt !== null }
    : undefined;
  return diagnoseCreateConversion(s ?? undefined, target, input);
}

export async function convertToTransfer(userId: string, input: ConvertInput): Promise<ConvertResult> {
  const groupId = randomUUID();
  try {
    if (input.mode === "pair") {
      const res = await getDb().execute(
        convertPairSql(userId, groupId, input.sourceId, input.counterpartId),
      );
      if (rowsOf(res).length === 2) return { ok: true, groupId };
    } else {
      const res = await getDb().execute(convertCreateSql(userId, groupId, input));
      const row = rowsOf(res)[0];
      if (row && Number(row.updated) === 1 && Number(row.inserted) === 1) {
        return { ok: true, groupId };
      }
    }
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  return { ok: false, reason: await diagnoseConversion(userId, input) };
}

/**
 * Deshace una conversión en UNA sentencia. Exige exactamente 2 patas y al menos una marcada. Las filas
 * marcadas (o enlazadas por bank-sync, con external_id) vuelven a ingreso/gasto; la pata creada sin enlazar se borra.
 */
export function revertConversionSql(userId: string, groupId: string): SQL {
  return sql`
    with legs as (
      select t.id, t.app_converted_at, t.external_id
      from transactions t
      where t.transfer_group_id = ${groupId}::uuid and t.user_id = ${userId}::uuid and t.type = 'transfer'
      for update of t
    ),
    ok as (
      select 1 as ok from legs
      having count(*) = 2 and count(*) filter (where app_converted_at is not null) >= 1
    ),
    restored as (
      update transactions t
      set type = case when t.transfer_direction = 'out' then 'expense'::transaction_type else 'income'::transaction_type end,
          category_id = coalesce(
            (select c.id from categories c
              where c.id = t.pre_conversion_category_id and c.user_id = ${userId}::uuid and c.archived_at is null
                and c.kind::text = case when t.transfer_direction = 'out' then 'expense' else 'income' end),
            (select c.id from categories c
              where c.user_id = ${userId}::uuid and c.archived_at is null
                and c.kind::text = case when t.transfer_direction = 'out' then 'expense' else 'income' end
                and lower(c.name) = lower(${UNCATEGORIZED_CATEGORY_NAME})
              limit 1)),
          transfer_group_id = null, transfer_direction = null,
          pre_conversion_category_id = null, app_converted_at = null, updated_at = now()
      where t.user_id = ${userId}::uuid and t.transfer_group_id = ${groupId}::uuid and t.type = 'transfer'
        and (t.app_converted_at is not null or t.external_id is not null)
        and exists (select 1 from ok)
      returning t.id
    ),
    deleted as (
      delete from transactions t
      where t.user_id = ${userId}::uuid and t.transfer_group_id = ${groupId}::uuid and t.type = 'transfer'
        and t.app_converted_at is null and t.external_id is null
        and exists (select 1 from ok)
      returning t.id
    )
    select (select count(*) from legs)::int as found,
           (select count(*) from legs where app_converted_at is not null)::int as converted,
           (select count(*) from restored)::int as restored,
           (select count(*) from deleted)::int as deleted`;
}

export type RevertResult =
  | { ok: true; restored: number; deleted: number }
  | { ok: false; reason: "not_found" | "not_converted" };

export async function revertConversion(userId: string, groupId: string): Promise<RevertResult> {
  const res = await getDb().execute(revertConversionSql(userId, groupId));
  const row = rowsOf(res)[0];
  if (!row || Number(row.found) !== 2) return { ok: false, reason: "not_found" };
  if (Number(row.converted) === 0) return { ok: false, reason: "not_converted" };
  const restored = Number(row.restored);
  const deleted = Number(row.deleted);
  if (restored + deleted !== 2) return { ok: false, reason: "not_found" };
  return { ok: true, restored, deleted };
}
