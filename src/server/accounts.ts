import "server-only";
import { and, asc, desc, eq, exists, not, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { valuationsUpToSql, valuationTotalsSubquery } from "../db/valuation-sql";
import {
  accountBalanceSnapshots,
  accounts,
  transactions,
  type AccountType,
} from "../db/schema";
import { buildReconciliation } from "../lib/balance-reconciliation";
import { todayInTimeZone } from "../lib/periods";
import { rentabilityRanges } from "../lib/valuations";
import { rowsOf } from "./bank-imports";
import {
  ACCOUNT_TYPES,
  type AccountInput,
  type AccountListItem,
  type AccountTypeValue,
} from "../lib/accounts";

// tsc falla si el enum de la DB y la constante del cliente divergen.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const accountTypesInSync: Same<AccountType, AccountTypeValue> = true;
void accountTypesInSync;
void ACCOUNT_TYPES;

export type AccountMutationResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "has_transactions" };

// Subconsulta correlacionada: la cuenta tiene al menos un movimiento (de este usuario).
function accountHasTransactions(userId: string) {
  const db = getDb();
  return exists(
    db
      .select({ one: sql`1` })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), eq(transactions.accountId, accounts.id))),
  );
}

// Último snapshot por cuenta (de cualquier fuente): as_of desc, created_at desc.
function latestSnapshotSubquery(userId: string, alias: string) {
  const s = accountBalanceSnapshots;
  return getDb()
    .selectDistinctOn([s.accountId], {
      accountId: s.accountId,
      asOf: s.asOf,
      balanceMinor: s.balanceMinor,
      source: s.source,
    })
    .from(s)
    .where(eq(s.userId, userId))
    .orderBy(s.accountId, desc(s.asOf), desc(s.createdAt))
    .as(alias);
}

export function listAccountsQuery(userId: string, today: string) {
  const db = getDb();
  const snapT = latestSnapshotSubquery(userId, "snap_t");
  const snap = latestSnapshotSubquery(userId, "snap");
  const v = valuationTotalsSubquery(userId, rentabilityRanges(today), "v");
  const deltaCase = sql`case when ${transactions.duplicateOf} is not null then 0
                                  when ${transactions.type} = 'income' then ${transactions.amountMinor}
                                  when ${transactions.type} = 'expense' then -${transactions.amountMinor}
                                  when ${transactions.type} = 'transfer' and ${transactions.transferDirection} = 'in' then ${transactions.amountMinor}
                                  when ${transactions.type} = 'transfer' and ${transactions.transferDirection} = 'out' then -${transactions.amountMinor}
                                  else 0 end`;
  const t = db
    .select({
      accountId: transactions.accountId,
      delta: sql<string>`sum(${deltaCase})`.as("delta"),
      deltaAt: sql<string>`sum(case when ${snapT.asOf} is not null and ${transactions.occurredAt} <= ${snapT.asOf} then ${deltaCase} else 0 end)`.as(
        "delta_at",
      ),
      txCount: sql<number>`count(*)::int`.as("tx_count"),
    })
    .from(transactions)
    .leftJoin(snapT, eq(snapT.accountId, transactions.accountId))
    .where(eq(transactions.userId, userId))
    .groupBy(transactions.accountId)
    .as("t");
  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      currency: accounts.currency,
      initialBalanceMinor: accounts.initialBalanceMinor,
      archivedAt: accounts.archivedAt,
      balanceMinor: sql<number>`(${accounts.initialBalanceMinor} + coalesce(${t.delta}, 0) + coalesce(${v.total}, 0))::bigint`.mapWith(
        Number,
      ),
      txCount: sql<number>`coalesce(${t.txCount}, 0)::int`.mapWith(Number),
      snapshotAsOf: snap.asOf,
      snapshotSource: snap.source,
      snapshotBalanceMinor: sql<number | null>`${snap.balanceMinor}::bigint`.mapWith((v) =>
        v === null || v === undefined ? null : Number(v),
      ),
      appAtSnapshotMinor: sql<number | null>`case when ${snap.asOf} is null then null else (${accounts.initialBalanceMinor} + coalesce(${t.deltaAt}, 0) + ${valuationsUpToSql(userId, accounts.id, snap.asOf)})::bigint end`.mapWith(
        (v) => (v === null || v === undefined ? null : Number(v)),
      ),
      valuationCount: sql<number>`coalesce(${v.count}, 0)::int`.mapWith(Number),
      valuationMonthMinor: sql<number>`coalesce(${v.month}, 0)::bigint`.mapWith(Number),
      valuationYearMinor: sql<number>`coalesce(${v.year}, 0)::bigint`.mapWith(Number),
    })
    .from(accounts)
    .leftJoin(t, eq(t.accountId, accounts.id))
    .leftJoin(snap, eq(snap.accountId, accounts.id))
    .leftJoin(v, eq(v.accountId, accounts.id))
    .where(eq(accounts.userId, userId))
    .orderBy(
      sql`${accounts.archivedAt} is not null`,
      sql`lower(${accounts.name})`,
      asc(accounts.createdAt),
    );
}

export function insertAccountQuery(userId: string, input: AccountInput) {
  return getDb()
    .insert(accounts)
    .values({
      userId,
      name: input.name,
      type: input.type,
      currency: input.currency,
      initialBalanceMinor: input.initialBalanceMinor,
    })
    .returning({ id: accounts.id });
}

export function updateAccountQuery(userId: string, id: string, input: AccountInput) {
  return getDb()
    .update(accounts)
    .set({
      name: input.name,
      type: input.type,
      currency: input.currency,
      initialBalanceMinor: input.initialBalanceMinor,
    })
    .where(
      and(
        eq(accounts.id, id),
        eq(accounts.userId, userId),
        or(eq(accounts.currency, input.currency), not(accountHasTransactions(userId))),
      ),
    )
    .returning({ id: accounts.id });
}

export function setAccountArchivedQuery(userId: string, id: string, archived: boolean) {
  return getDb()
    .update(accounts)
    .set({ archivedAt: archived ? sql`now()` : null })
    .where(and(eq(accounts.id, id), eq(accounts.userId, userId)))
    .returning({ id: accounts.id });
}

export function deleteAccountQuery(userId: string, id: string) {
  return getDb()
    .delete(accounts)
    .where(
      and(eq(accounts.id, id), eq(accounts.userId, userId), not(accountHasTransactions(userId))),
    )
    .returning({ id: accounts.id });
}

export function getAccountQuery(userId: string, id: string) {
  return getDb()
    .select({ id: accounts.id, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.id, id), eq(accounts.userId, userId)))
    .limit(1);
}

export async function listAccountsWithBalance(userId: string): Promise<AccountListItem[]> {
  const rows = await listAccountsQuery(userId, todayInTimeZone());
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type as AccountTypeValue,
    currency: r.currency,
    initialBalanceMinor: r.initialBalanceMinor,
    balanceMinor: r.balanceMinor,
    archived: r.archivedAt !== null,
    hasTransactions: r.txCount > 0,
    reconciliation: buildReconciliation({
      asOf: r.snapshotAsOf,
      source: r.snapshotSource,
      bankMinor: r.snapshotBalanceMinor,
      appAtAsOfMinor: r.appAtSnapshotMinor,
    }),
    valuation:
      r.valuationCount > 0
        ? { monthMinor: r.valuationMonthMinor, yearMinor: r.valuationYearMinor }
        : null,
  }));
}

export async function createAccount(userId: string, input: AccountInput): Promise<{ id: string }> {
  const [row] = await insertAccountQuery(userId, input);
  return { id: row.id };
}

export async function updateAccount(
  userId: string,
  id: string,
  input: AccountInput,
): Promise<AccountMutationResult> {
  const rows = await updateAccountQuery(userId, id, input);
  if (rows.length === 1) return { ok: true };
  const [acc] = await getAccountQuery(userId, id);
  // Solo puede fallar por la condición de moneda.
  return acc ? { ok: false, reason: "has_transactions" } : { ok: false, reason: "not_found" };
}

export async function setAccountArchived(
  userId: string,
  id: string,
  archived: boolean,
): Promise<AccountMutationResult> {
  const rows = await setAccountArchivedQuery(userId, id, archived);
  return rows.length === 1 ? { ok: true } : { ok: false, reason: "not_found" };
}

export async function deleteAccount(userId: string, id: string): Promise<AccountMutationResult> {
  try {
    const rows = await deleteAccountQuery(userId, id);
    if (rows.length === 1) return { ok: true };
  } catch (err) {
    // 23503: violación de FK (carrera con un movimiento recién creado).
    if (isFkViolation(err)) return { ok: false, reason: "has_transactions" };
    throw err;
  }
  const [acc] = await getAccountQuery(userId, id);
  return acc ? { ok: false, reason: "has_transactions" } : { ok: false, reason: "not_found" };
}

function isFkViolation(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    if ((e as { code?: unknown }).code === "23503") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export type AdjustBalanceResult =
  | { ok: true; oldInitialMinor: number; newInitialMinor: number }
  | { ok: false; reason: "not_found" | "unavailable" };

// Efecto de un movimiento en el saldo de su cuenta (alias `t`), igual que listAccountsQuery.
export const TX_DELTA_SQL = sql`case when t.duplicate_of is not null then 0
                              when t.type = 'income' then t.amount_minor
                              when t.type = 'expense' then -t.amount_minor
                              when t.type = 'transfer' and t.transfer_direction = 'in' then t.amount_minor
                              when t.type = 'transfer' and t.transfer_direction = 'out' then -t.amount_minor
                              else 0 end`;

/**
 * Recalcula el saldo inicial para que el saldo de la app coincida con el real (#116).
 * Modo snapshot: el monto sale del último snapshot, leído aquí (nunca del cliente).
 * Modo manual: el usuario informa el saldo real de hoy y se guarda también un snapshot `manual`.
 */
export async function adjustAccountBalance(
  userId: string,
  input:
    | { accountId: string; mode: "snapshot" }
    | { accountId: string; mode: "manual"; realMinor: number; asOf: string },
): Promise<AdjustBalanceResult> {
  const db = getDb();
  const id = input.accountId;
  const result =
    input.mode === "snapshot"
      ? await db.execute(sql`
          with s as (
            select as_of, balance_minor from account_balance_snapshots
            where user_id = ${userId}::uuid and account_id = ${id}::uuid
            order by as_of desc, created_at desc limit 1),
          d as (
            select coalesce(sum(${TX_DELTA_SQL}), 0)::bigint
                   + ${valuationsUpToSql(userId, sql`${id}::uuid`, sql`(select as_of from s)`)} as delta
            from transactions t, s
            where t.user_id = ${userId}::uuid and t.account_id = ${id}::uuid and t.occurred_at <= s.as_of)
          update accounts a
          set initial_balance_minor = s.balance_minor - d.delta, updated_at = now()
          from s, d, accounts prev
          where a.id = ${id}::uuid and a.user_id = ${userId}::uuid and a.archived_at is null and prev.id = a.id
          returning prev.initial_balance_minor::text as old_initial, a.initial_balance_minor::text as new_initial`)
      : await db.execute(sql`
          with d as (
            select coalesce(sum(${TX_DELTA_SQL}), 0)::bigint
                   + ${valuationsUpToSql(userId, sql`${id}::uuid`, sql`${input.asOf}::date`)} as delta
            from transactions t
            where t.user_id = ${userId}::uuid and t.account_id = ${id}::uuid
              and t.occurred_at <= ${input.asOf}::date),
          upd as (
            update accounts a
            set initial_balance_minor = ${String(input.realMinor)}::bigint - d.delta, updated_at = now()
            from d, accounts prev
            where a.id = ${id}::uuid and a.user_id = ${userId}::uuid and a.archived_at is null and prev.id = a.id
            returning a.id, prev.initial_balance_minor as old_initial, a.initial_balance_minor as new_initial),
          snap as (
            insert into account_balance_snapshots (user_id, account_id, as_of, balance_minor, source)
            select ${userId}::uuid, upd.id, ${input.asOf}::date, ${String(input.realMinor)}::bigint, 'manual' from upd
            on conflict (account_id, as_of, source) do update
              set balance_minor = excluded.balance_minor, created_at = now()
            returning id)
          select old_initial::text as old_initial, new_initial::text as new_initial,
                 (select count(*) from snap)::int as snaps from upd`);
  const rows = rowsOf(result);
  if (rows.length === 1) {
    return {
      ok: true,
      oldInitialMinor: Number(String(rows[0].old_initial)),
      newInitialMinor: Number(String(rows[0].new_initial)),
    };
  }
  const [acc] = await getAccountQuery(userId, id);
  return acc ? { ok: false, reason: "unavailable" } : { ok: false, reason: "not_found" };
}
