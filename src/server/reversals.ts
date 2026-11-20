import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { notDuplicateSql } from "../db/duplicate-sql";
import { groupRefundedMinorSql } from "../db/reversal-sql";
import { transactions } from "../db/schema";
import {
  REFUND_CANDIDATES_LIMIT,
  REFUND_MAX_DAYS,
  REVERSAL_PROPOSAL_EDGES_LIMIT,
  REVERSAL_PROPOSAL_MAX_DAYS,
  validateRefundLink,
  type RefundCandidate,
  type RefundDialogData,
  type RefundLinkFailure,
  type ReversalEdge,
  type ReversalRow,
} from "../lib/reversals";
import type { TransactionTypeValue } from "../lib/transactions";
import { rowsOf } from "./bank-imports";
import { UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";

/*
 * #110: reversos y devoluciones. Cada escritura es `db.batch([lock, sentencia])`: neon-http corre el
 * batch en UNA transacción, el lock por cuenta serializa vinculaciones concurrentes y la sentencia de
 * escritura (con snapshot posterior al lock) valida todo en su WHERE/CTE. Ver docs/architecture.md.
 */

function idList(ids: string[]): SQL {
  return sql`(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
}

/** Lock advisory (de transacción) por cada cuenta de las filas indicadas, en orden estable. */
export function reversalLockSql(userId: string, txIds: string[]): SQL {
  return sql`
    select pg_advisory_xact_lock(k) from (
      select distinct hashtextextended('moneytor:reversal:' || t.account_id::text, 0) as k
      from transactions t
      where t.user_id = ${userId}::uuid and t.id in ${idList(txIds)}
      order by 1) s`;
}

/** Lo mismo, por las cuentas de las filas de un grupo. */
export function reversalGroupLockSql(userId: string, groupId: string): SQL {
  return sql`
    select pg_advisory_xact_lock(k) from (
      select distinct hashtextextended('moneytor:reversal:' || t.account_id::text, 0) as k
      from transactions t
      where t.user_id = ${userId}::uuid and t.reversal_group_id = ${groupId}::uuid
      order by 1) s`;
}

/**
 * Vincula devoluciones a un gasto en UNA sentencia. Valida en el WHERE: todo del usuario, misma
 * cuenta, 1 gasto sin transferencia, ingresos sin grupo ni transferencia en la ventana y
 * Σ (ya vinculadas + nuevas) ≤ gasto. Si algo no calza actualiza 0 filas.
 */
export function linkRefundsSql(
  userId: string,
  expenseId: string,
  incomeIds: string[],
  newGroupId: string,
): SQL {
  return sql`
    with x as (
      select e.id, e.account_id, e.amount_minor, e.occurred_at, e.reversal_group_id,
             coalesce(e.reversal_group_id, ${newGroupId}::uuid) as group_id
      from transactions e
      where e.id = ${expenseId}::uuid and e.user_id = ${userId}::uuid and e.type = 'expense'
        and e.transfer_group_id is null and ${notDuplicateSql("e")}
      for update of e
    ),
    prev as (
      select coalesce(sum(r.amount_minor), 0)::bigint as refunded
      from transactions r, x
      where r.user_id = ${userId}::uuid and r.type = 'income'
        and x.reversal_group_id is not null and r.reversal_group_id = x.reversal_group_id
    ),
    inc as (
      select i.id, i.amount_minor
      from transactions i, x
      where i.user_id = ${userId}::uuid and i.id in ${idList(incomeIds)}
        and i.type = 'income' and i.transfer_group_id is null and i.reversal_group_id is null
        and ${notDuplicateSql("i")}
        and i.account_id = x.account_id
        and i.occurred_at >= x.occurred_at
        and i.occurred_at <= x.occurred_at + ${REFUND_MAX_DAYS}::int
      for update of i
    ),
    ok as (
      select x.id as expense_id, x.group_id from x, prev
      where (select count(*) from inc) = ${incomeIds.length}::int
        and prev.refunded + (select coalesce(sum(amount_minor), 0) from inc) <= x.amount_minor
    )
    update transactions t
    set reversal_group_id = ok.group_id, updated_at = now()
    from ok
    where t.user_id = ${userId}::uuid and (t.id = ok.expense_id or t.id in (select id from inc))
    returning t.id::text as id`;
}

export async function linkRefunds(
  userId: string,
  expenseId: string,
  incomeIds: string[],
): Promise<{ ok: true } | { ok: false; reason: RefundLinkFailure }> {
  const db = getDb();
  const newGroupId = randomUUID();
  try {
    const [, res] = await db.batch([
      db.execute(reversalLockSql(userId, [expenseId])),
      db.execute(linkRefundsSql(userId, expenseId, incomeIds, newGroupId)),
    ]);
    if (rowsOf(res).length === incomeIds.length + 1) return { ok: true };
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  // Diagnóstico (solo para el mensaje): por qué no se vinculó.
  const [rows, prevRes] = await db.batch([
    db
      .select({
        id: transactions.id,
        type: transactions.type,
        accountId: transactions.accountId,
        amountMinor: transactions.amountMinor,
        occurredAt: transactions.occurredAt,
        transferGroupId: transactions.transferGroupId,
        reversalGroupId: transactions.reversalGroupId,
      })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), inArray(transactions.id, [expenseId, ...incomeIds]))),
    db.execute(sql`
      select coalesce(sum(amount_minor), 0)::text as refunded from transactions
      where user_id = ${userId}::uuid and type = 'income'
        and reversal_group_id = (select reversal_group_id from transactions
                                 where id = ${expenseId}::uuid and user_id = ${userId}::uuid)`),
  ]);
  const byId = new Map<string, ReversalRow>(
    rows.map((r) => [r.id, { ...r, type: r.type as TransactionTypeValue }]),
  );
  const prev = Number(rowsOf(prevRes)[0]?.refunded ?? 0);
  const v = validateRefundLink(
    byId.get(expenseId),
    incomeIds.map((id) => byId.get(id)),
    prev,
  );
  return { ok: false, reason: v.ok ? "conflict" : v.reason };
}

/**
 * Quita devoluciones. Si el grupo queda sin devoluciones, también suelta el gasto.
 */
export function unlinkRefundsSql(userId: string, incomeIds: string[]): SQL {
  return sql`
    with tgt as (
      select i.id, i.reversal_group_id as group_id from transactions i
      where i.user_id = ${userId}::uuid and i.id in ${idList(incomeIds)}
        and i.type = 'income' and i.reversal_group_id is not null
    ),
    emptied as (
      select g.group_id from (select distinct group_id from tgt) g
      where not exists (
        select 1 from transactions r
        where r.user_id = ${userId}::uuid and r.type = 'income' and r.reversal_group_id = g.group_id
          and r.id not in (select id from tgt))
    )
    update transactions t
    set reversal_group_id = null, updated_at = now()
    where t.user_id = ${userId}::uuid
      and (t.id in (select id from tgt)
           or (t.type = 'expense' and t.reversal_group_id in (select group_id from emptied)))
    returning t.id::text as id, t.type::text as type`;
}

/** Devuelve cuántas filas `income` se soltaron (0 = no encontrado). */
export async function unlinkRefunds(userId: string, incomeIds: string[]): Promise<number> {
  const db = getDb();
  const [, res] = await db.batch([
    db.execute(reversalLockSql(userId, incomeIds)),
    db.execute(unlinkRefundsSql(userId, incomeIds)),
  ]);
  return rowsOf(res).filter((r) => r.type === "income").length;
}

export function undoReversalSql(userId: string, groupId: string): SQL {
  return sql`
    update transactions set reversal_group_id = null, updated_at = now()
    where user_id = ${userId}::uuid and reversal_group_id = ${groupId}::uuid
    returning id::text as id`;
}

export async function undoReversal(userId: string, groupId: string): Promise<number> {
  const db = getDb();
  const [, res] = await db.batch([
    db.execute(reversalGroupLockSql(userId, groupId)),
    db.execute(undoReversalSql(userId, groupId)),
  ]);
  return rowsOf(res).length;
}

/**
 * Datos del diálogo en 1 sentencia: una fila por devolución vinculada o candidata, con las columnas
 * del gasto repetidas; si no hay ninguna, una fila con `kind` null.
 */
export function refundDialogSql(userId: string, expenseId: string): SQL {
  return sql`
    with x as (
      select e.id, e.account_id, e.amount_minor, e.occurred_at, e.note, e.reversal_group_id,
             a.currency::text as currency, a.name as account_name,
             ${groupRefundedMinorSql(userId, "e")} as refunded
      from transactions e
      join accounts a on a.id = e.account_id and a.user_id = ${userId}::uuid
      where e.id = ${expenseId}::uuid and e.user_id = ${userId}::uuid and e.type = 'expense'
    ),
    linked as (
      select i.id, i.amount_minor, i.occurred_at, i.note, i.category_id, 'linked'::text as kind
      from transactions i join x on x.reversal_group_id is not null and i.reversal_group_id = x.reversal_group_id
      where i.user_id = ${userId}::uuid and i.type = 'income'
    ),
    cand as (
      select i.id, i.amount_minor, i.occurred_at, i.note, i.category_id, 'candidate'::text as kind
      from transactions i join x on i.account_id = x.account_id
      where i.user_id = ${userId}::uuid and i.type = 'income' and i.reversal_group_id is null
        and i.transfer_group_id is null and ${notDuplicateSql("i")}
        and i.occurred_at >= x.occurred_at and i.occurred_at <= x.occurred_at + ${REFUND_MAX_DAYS}::int
        and i.amount_minor <= x.amount_minor - x.refunded
      order by i.occurred_at, i.id
      limit ${REFUND_CANDIDATES_LIMIT}::int
    ),
    items as (select * from linked union all select * from cand)
    select x.id::text as expense_id, x.amount_minor::text as expense_amount,
           x.occurred_at::text as expense_date, x.note as expense_note,
           x.reversal_group_id::text as group_id, x.currency, x.account_name,
           x.refunded::text as refunded,
           it.id::text as id, it.amount_minor::text as amount_minor, it.occurred_at::text as occurred_at,
           it.note, c.name as category_name, it.kind
    from x
    left join items it on true
    left join categories c on c.id = it.category_id and c.user_id = ${userId}::uuid
    order by it.kind desc nulls last, it.occurred_at, it.id`;
}

export async function getRefundDialogData(
  userId: string,
  expenseId: string,
): Promise<RefundDialogData | null> {
  const rows = rowsOf(await getDb().execute(refundDialogSql(userId, expenseId)));
  const first = rows[0];
  if (!first) return null;
  const linked: RefundCandidate[] = [];
  const candidates: RefundCandidate[] = [];
  for (const r of rows) {
    if (r.kind == null) continue;
    const item: RefundCandidate = {
      id: String(r.id),
      amountMinor: Number(r.amount_minor),
      occurredAt: String(r.occurred_at),
      note: r.note == null ? null : String(r.note),
      categoryName: r.category_name == null ? null : String(r.category_name),
    };
    (r.kind === "linked" ? linked : candidates).push(item);
  }
  return {
    expense: {
      id: String(first.expense_id),
      amountMinor: Number(first.expense_amount),
      currency: String(first.currency),
      occurredAt: String(first.expense_date),
      accountName: String(first.account_name),
      note: first.expense_note == null ? null : String(first.expense_note),
      groupId: first.group_id == null ? null : String(first.group_id),
      refundedMinor: Number(first.refunded),
    },
    linked,
    candidates,
  };
}

/** Aristas (gasto, ingreso del mismo monto, misma cuenta, +0..+7 días) para proponer reversos totales. */
export function reversalProposalsSql(userId: string): SQL {
  return sql`
    select e.id::text as expense_id, i.id::text as income_id, e.account_id::text as account_id,
           a.name as account_name, a.currency::text as currency, e.amount_minor::text as amount_minor,
           e.occurred_at::text as expense_date, i.occurred_at::text as income_date,
           e.note as expense_note, i.note as income_note
    from transactions e
    join transactions i on i.user_id = ${userId}::uuid and i.account_id = e.account_id
         and i.type = 'income' and i.amount_minor = e.amount_minor
         and i.reversal_group_id is null and i.transfer_group_id is null
         and ${notDuplicateSql("i")}
         and i.occurred_at >= e.occurred_at
         and i.occurred_at <= e.occurred_at + ${REVERSAL_PROPOSAL_MAX_DAYS}::int
    join accounts a on a.id = e.account_id and a.user_id = ${userId}::uuid
    where e.user_id = ${userId}::uuid and e.type = 'expense' and e.reversal_group_id is null
      and ${notDuplicateSql("e")}
      and not exists (select 1 from reversal_dismissals d
                      where d.user_id = ${userId}::uuid and d.expense_id = e.id and d.income_id = i.id)
    order by e.occurred_at desc, e.id, i.id
    limit ${REVERSAL_PROPOSAL_EDGES_LIMIT}::int`;
}

export function mapReversalEdgeRow(r: Record<string, unknown>): ReversalEdge {
  return {
    expenseId: String(r.expense_id),
    incomeId: String(r.income_id),
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    currency: String(r.currency),
    amountMinor: Number(r.amount_minor),
    expenseDate: String(r.expense_date),
    incomeDate: String(r.income_date),
    expenseNote: r.expense_note == null ? null : String(r.expense_note),
    incomeNote: r.income_note == null ? null : String(r.income_note),
  };
}

export function dismissReversalProposalSql(userId: string, expenseId: string, incomeId: string): SQL {
  return sql`
    insert into reversal_dismissals (user_id, expense_id, income_id)
    select ${userId}::uuid, e.id, i.id from transactions e, transactions i
    where e.id = ${expenseId}::uuid and e.user_id = ${userId}::uuid and e.type = 'expense'
      and i.id = ${incomeId}::uuid and i.user_id = ${userId}::uuid and i.type = 'income'
    on conflict (user_id, expense_id, income_id) do update set created_at = reversal_dismissals.created_at
    returning id::text as id`;
}

export async function dismissReversalProposal(
  userId: string,
  expenseId: string,
  incomeId: string,
): Promise<boolean> {
  const res = await getDb().execute(dismissReversalProposalSql(userId, expenseId, incomeId));
  return rowsOf(res).length === 1;
}
