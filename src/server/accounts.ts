import "server-only";
import { and, asc, eq, exists, not, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, transactions, type AccountType } from "../db/schema";
import {
  ACCOUNT_TYPES,
  type AccountInput,
  type AccountListItem,
  type AccountTypeValue,
} from "../lib/accounts";
import type { CurrencyCode } from "../lib/money";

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

export function listAccountsQuery(userId: string) {
  const db = getDb();
  const t = db
    .select({
      accountId: transactions.accountId,
      delta: sql<string>`sum(case when ${transactions.type} = 'income' then ${transactions.amountMinor}
                                  when ${transactions.type} = 'expense' then -${transactions.amountMinor}
                                  when ${transactions.type} = 'transfer' and ${transactions.transferDirection} = 'in' then ${transactions.amountMinor}
                                  when ${transactions.type} = 'transfer' and ${transactions.transferDirection} = 'out' then -${transactions.amountMinor}
                                  else 0 end)`.as("delta"),
      txCount: sql<number>`count(*)::int`.as("tx_count"),
    })
    .from(transactions)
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
      balanceMinor: sql<number>`(${accounts.initialBalanceMinor} + coalesce(${t.delta}, 0))::bigint`.mapWith(
        Number,
      ),
      txCount: sql<number>`coalesce(${t.txCount}, 0)::int`.mapWith(Number),
    })
    .from(accounts)
    .leftJoin(t, eq(t.accountId, accounts.id))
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
  const rows = await listAccountsQuery(userId);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type as AccountTypeValue,
    currency: r.currency as CurrencyCode,
    initialBalanceMinor: r.initialBalanceMinor,
    balanceMinor: r.balanceMinor,
    archived: r.archivedAt !== null,
    hasTransactions: r.txCount > 0,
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
