import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { duplicateDismissals } from "../db/schema";
import {
  DUPLICATE_CANDIDATES_LIMIT,
  DUPLICATE_MAX_DAYS,
  DUPLICATE_WINDOW_MONTHS,
  buildDuplicateGroups,
  duplicateGroupKey,
  planDuplicateResolution,
  type DuplicateCandidateRow,
  type DuplicateEntryType,
  type DuplicateFailureReason,
  type DuplicateGroupRowFull,
  type DuplicateGroupsResult,
  type DuplicateResolutionPlan,
} from "../lib/duplicates";
import { rowsOf } from "./bank-imports";

/*
 * #118: posibles duplicados. La detección es 1 sentencia (candidatos) + 1 lectura de descartes en un
 * `db.batch`; el agrupado fino (glosa normalizada) es lógica pura en src/lib/duplicates.ts.
 * Resolver es UNA sentencia todo-o-nada (neon-http no tiene transacciones interactivas).
 */

function idList(ids: string[]): SQL {
  return sql`(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
}

/** Filas con al menos otra fila igual (cuenta, tipo, monto) a ≤ 1 día, sin transferencia, reverso ni marca. */
export function duplicateCandidatesSql(userId: string): SQL {
  const u = sql`${userId}::uuid`;
  return sql`
    with base as (
      select t.id, t.account_id, t.type, t.amount_minor, t.occurred_at, t.note, t.source,
             t.external_id, t.category_id, t.created_at
      from transactions t
      where t.user_id = ${u} and t.type in ('income', 'expense')
        and t.transfer_group_id is null and t.reversal_group_id is null and t.duplicate_of is null
        and t.occurred_at >= (current_date - make_interval(months => ${DUPLICATE_WINDOW_MONTHS}::int))::date
    ),
    hit as (
      select a.id from base a
      join base b on b.account_id = a.account_id and b.type = a.type and b.amount_minor = a.amount_minor
       and b.id <> a.id
       and b.occurred_at between a.occurred_at - ${DUPLICATE_MAX_DAYS}::int and a.occurred_at + ${DUPLICATE_MAX_DAYS}::int
      group by a.id
    )
    select b.id::text as id, b.account_id::text as account_id, a.name as account_name, a.currency::text as currency,
           b.type::text as type, b.amount_minor::text as amount_minor, b.occurred_at::text as occurred_at,
           b.note, b.source, (b.external_id is not null) as has_external_id,
           b.category_id::text as category_id, c.name as category_name,
           exists (select 1 from receipts r where r.transaction_id = b.id and r.user_id = ${u}) as has_receipt,
           (row_number() over (order by b.created_at, b.id))::int as created_rank
    from base b
    join hit on hit.id = b.id
    join accounts a on a.id = b.account_id and a.user_id = ${u}
    left join categories c on c.id = b.category_id and c.user_id = ${u}
    order by b.occurred_at desc, b.id desc
    limit ${DUPLICATE_CANDIDATES_LIMIT}::int`;
}

export function mapDuplicateCandidateRow(r: Record<string, unknown>): DuplicateCandidateRow {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    currency: String(r.currency),
    type: String(r.type) as DuplicateEntryType,
    amountMinor: Number(r.amount_minor),
    occurredAt: String(r.occurred_at),
    note: r.note == null ? null : String(r.note),
    source: r.source == null ? null : String(r.source),
    hasExternalId: r.has_external_id === true,
    categoryId: r.category_id == null ? null : String(r.category_id),
    categoryName: r.category_name == null ? null : String(r.category_name),
    hasReceipt: r.has_receipt === true,
    createdRank: Number(r.created_rank),
  };
}

export async function getDuplicateGroups(userId: string): Promise<DuplicateGroupsResult> {
  const db = getDb();
  const [cand, dis] = await db.batch([
    db.execute(duplicateCandidatesSql(userId)),
    db
      .select({ key: duplicateDismissals.groupKey })
      .from(duplicateDismissals)
      .where(eq(duplicateDismissals.userId, userId)),
  ]);
  return buildDuplicateGroups(
    rowsOf(cand).map(mapDuplicateCandidateRow),
    new Set(dis.map((d) => d.key)),
  );
}

/** Las filas indicadas con las columnas de detección más los vínculos (para validar el grupo). */
export function duplicateGroupRowsSql(userId: string, ids: string[]): SQL {
  const u = sql`${userId}::uuid`;
  return sql`
    select t.id::text as id, t.account_id::text as account_id, a.name as account_name, a.currency::text as currency,
           t.type::text as type, t.amount_minor::text as amount_minor, t.occurred_at::text as occurred_at,
           t.note, t.source, (t.external_id is not null) as has_external_id,
           t.category_id::text as category_id, c.name as category_name,
           exists (select 1 from receipts r where r.transaction_id = t.id and r.user_id = ${u}) as has_receipt,
           (row_number() over (order by t.created_at, t.id))::int as created_rank,
           t.transfer_group_id::text as transfer_group_id, t.reversal_group_id::text as reversal_group_id,
           t.duplicate_of::text as duplicate_of
    from transactions t
    join accounts a on a.id = t.account_id and a.user_id = ${u}
    left join categories c on c.id = t.category_id and c.user_id = ${u}
    where t.user_id = ${u} and t.id in ${idList(ids)}`;
}

function mapGroupRowFull(r: Record<string, unknown>): DuplicateGroupRowFull {
  return {
    ...mapDuplicateCandidateRow(r),
    transferGroupId: r.transfer_group_id == null ? null : String(r.transfer_group_id),
    reversalGroupId: r.reversal_group_id == null ? null : String(r.reversal_group_id),
    duplicateOf: r.duplicate_of == null ? null : String(r.duplicate_of),
  };
}

/**
 * Borra las sobrantes sin external_id y marca las que tienen (duplicate_of = la conservada), en UNA
 * sentencia. El guard exige que las n filas del grupo (conservada incluida) sigan siendo del usuario y
 * sin cambios; si no calza, no se escribe nada.
 */
export function resolveDuplicateSql(
  userId: string,
  plan: Extract<DuplicateResolutionPlan, { ok: true }>,
): SQL {
  const u = sql`${userId}::uuid`;
  const payload = JSON.stringify(
    plan.items.map((i) => ({ id: i.id, role: i.role, occurred_at: i.occurredAt, note: i.note })),
  );
  return sql`
    with x as (
      select * from jsonb_to_recordset(${payload}::jsonb) as x(id uuid, role text, occurred_at date, note text)
    ),
    g as (
      select t.id from transactions t join x on x.id = t.id
      where t.user_id = ${u} and t.account_id = ${plan.accountId}::uuid and t.type = ${plan.type}::transaction_type
        and t.amount_minor = ${String(plan.amountMinor)}::bigint and t.occurred_at = x.occurred_at
        and t.note is not distinct from x.note
        and t.transfer_group_id is null and t.reversal_group_id is null and t.duplicate_of is null
        and (x.role = 'keep' or (x.role = 'delete' and t.external_id is null)
             or (x.role = 'mark' and t.external_id is not null))
      for update of t
    ),
    ok as (select 1 as ok where (select count(*) from g) = ${plan.items.length}::int),
    del as (
      delete from transactions t using x, ok
      where t.id = x.id and x.role = 'delete' and t.user_id = ${u} and t.id in (select id from g)
      returning t.id
    ),
    mark as (
      update transactions t set duplicate_of = ${plan.keeperId}::uuid, updated_at = now()
      from x, ok
      where t.id = x.id and x.role = 'mark' and t.user_id = ${u} and t.id in (select id from g)
      returning t.id
    )
    select (select count(*) from del)::int as deleted, (select count(*) from mark)::int as marked`;
}

export async function resolveDuplicateGroup(
  userId: string,
  ids: string[],
): Promise<
  | { ok: true; deleted: number; marked: number }
  | { ok: false; reason: DuplicateFailureReason }
> {
  const db = getDb();
  const rows = rowsOf(await db.execute(duplicateGroupRowsSql(userId, ids))).map(mapGroupRowFull);
  if (rows.length !== ids.length) return { ok: false, reason: "not_found" };
  const plan = planDuplicateResolution(rows);
  if (!plan.ok) return { ok: false, reason: "stale" };
  const res = rowsOf(await db.execute(resolveDuplicateSql(userId, plan)));
  const deleted = Number(res[0]?.deleted ?? 0);
  const marked = Number(res[0]?.marked ?? 0);
  if (deleted + marked !== plan.items.length - 1) return { ok: false, reason: "stale" };
  return { ok: true, deleted, marked };
}

export function dismissDuplicateGroupSql(userId: string, key: string, ids: string[]): SQL {
  return sql`
    insert into duplicate_dismissals (user_id, group_key)
    select ${userId}::uuid, ${key}
    where (select count(*) from transactions
           where user_id = ${userId}::uuid and id in ${idList(ids)}) = ${ids.length}::int
    on conflict (user_id, group_key) do update set created_at = duplicate_dismissals.created_at
    returning id::text as id`;
}

export async function dismissDuplicateGroup(userId: string, ids: string[]): Promise<boolean> {
  const res = await getDb().execute(dismissDuplicateGroupSql(userId, duplicateGroupKey(ids), ids));
  return rowsOf(res).length === 1;
}
