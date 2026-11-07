import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, transactions } from "../db/schema";
import { isCurrencyCode, type CurrencyCode } from "../lib/money";
import type { TransferInput } from "../lib/transactions";

/*
 * Una transferencia son dos filas `transfer` con el mismo `transfer_group_id`:
 * `out` (cuenta origen) e `in` (cuenta destino). Cada escritura es UNA sentencia SQL
 * (el driver neon-http no tiene transacciones interactivas). No se usa `db.batch`:
 * las validaciones (dueño de ambas cuentas, cuentas distintas, no archivadas, moneda
 * esperada, montos iguales si misma moneda) deben condicionar AMBAS patas; en un batch,
 * un segundo INSERT ... SELECT sin filas no falla y quedaría una pata huérfana. Con una
 * sentencia, si `refs` queda vacío no se escribe nada y cualquier fallo revierte todo.
 * El par se localiza por `transfer_group_id` + `user_id`.
 * Nota: `FOR SHARE` no se permite con `UNION`; por eso las patas salen de un CROSS JOIN.
 */

export type TransferFailureReason =
  | "not_found"
  | "same_account"
  | "from_invalid"
  | "to_invalid"
  | "from_archived"
  | "to_archived"
  | "currency_changed"
  | "amount_mismatch"
  | "conflict";
export type TransferMutationResult =
  | { ok: true }
  | { ok: false; reason: TransferFailureReason };

export async function getAccountCurrencies(
  userId: string,
  ids: string[],
): Promise<Map<string, CurrencyCode>> {
  const map = new Map<string, CurrencyCode>();
  if (ids.length === 0) return map;
  const rows = await getDb()
    .select({ id: accounts.id, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), inArray(accounts.id, ids)));
  for (const r of rows) if (isCurrencyCode(r.currency)) map.set(r.id, r.currency);
  return map;
}

export function insertTransferSql(userId: string, groupId: string, input: TransferInput): SQL {
  return sql`
    with refs as (
      select src.id as src_id, dst.id as dst_id
      from accounts src, accounts dst
      where src.id = ${input.fromAccountId}::uuid and src.user_id = ${userId}::uuid
        and src.archived_at is null and src.currency = ${input.fromCurrency}
        and dst.id = ${input.toAccountId}::uuid and dst.user_id = ${userId}::uuid
        and dst.archived_at is null and dst.currency = ${input.toCurrency}
        and src.id <> dst.id
        and (src.currency <> dst.currency or ${input.amountOutMinor}::bigint = ${input.amountInMinor}::bigint)
      for share of src, dst
    )
    insert into transactions (user_id, account_id, type, amount_minor, occurred_at, note, transfer_group_id, transfer_direction)
    select ${userId}::uuid,
           case when legs.dir = 'out' then refs.src_id else refs.dst_id end,
           'transfer'::transaction_type,
           case when legs.dir = 'out' then ${input.amountOutMinor}::bigint else ${input.amountInMinor}::bigint end,
           ${input.occurredAt}::date, ${input.note}, ${groupId}::uuid, legs.dir
    from refs cross join (values ('out'::transfer_direction), ('in'::transfer_direction)) as legs(dir)
    returning transactions.id`;
}

export function updateTransferSql(userId: string, groupId: string, input: TransferInput): SQL {
  return sql`
    with refs as (
      select o.id as out_id, i.id as in_id
      from transactions o, transactions i, accounts src, accounts dst
      where o.transfer_group_id = ${groupId}::uuid and o.user_id = ${userId}::uuid
        and o.type = 'transfer' and o.transfer_direction = 'out'
        and i.transfer_group_id = ${groupId}::uuid and i.user_id = ${userId}::uuid
        and i.type = 'transfer' and i.transfer_direction = 'in'
        and src.id = ${input.fromAccountId}::uuid and src.user_id = ${userId}::uuid
        and src.currency = ${input.fromCurrency}
        and (src.archived_at is null or src.id = o.account_id)
        and dst.id = ${input.toAccountId}::uuid and dst.user_id = ${userId}::uuid
        and dst.currency = ${input.toCurrency}
        and (dst.archived_at is null or dst.id = i.account_id)
        and src.id <> dst.id
        and (src.currency <> dst.currency or ${input.amountOutMinor}::bigint = ${input.amountInMinor}::bigint)
      for share of src, dst
    )
    update transactions
    set account_id = case when transactions.id = refs.out_id then ${input.fromAccountId}::uuid else ${input.toAccountId}::uuid end,
        amount_minor = case when transactions.id = refs.out_id then ${input.amountOutMinor}::bigint else ${input.amountInMinor}::bigint end,
        occurred_at = ${input.occurredAt}::date, note = ${input.note}, updated_at = now()
    from refs
    where transactions.id in (refs.out_id, refs.in_id) and transactions.user_id = ${userId}::uuid
    returning transactions.id`;
}

export function deleteTransferQuery(userId: string, groupId: string) {
  return getDb()
    .delete(transactions)
    .where(
      and(
        eq(transactions.transferGroupId, groupId),
        eq(transactions.userId, userId),
        eq(transactions.type, "transfer"),
      ),
    )
    .returning({ id: transactions.id });
}

// Solo se llama cuando la escritura no devolvió las 2 filas, para dar un mensaje específico.
export async function diagnoseTransfer(
  userId: string,
  input: TransferInput,
  groupId?: string,
): Promise<TransferFailureReason> {
  const db = getDb();
  const [legs, accRows] = await Promise.all([
    groupId
      ? db
          .select({
            accountId: transactions.accountId,
            direction: transactions.transferDirection,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.transferGroupId, groupId),
              eq(transactions.userId, userId),
              eq(transactions.type, "transfer"),
            ),
          )
      : Promise.resolve([]),
    db
      .select({ id: accounts.id, archivedAt: accounts.archivedAt, currency: accounts.currency })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          inArray(accounts.id, [input.fromAccountId, input.toAccountId]),
        ),
      ),
  ]);
  const outLeg = legs.find((l) => l.direction === "out");
  const inLeg = legs.find((l) => l.direction === "in");
  if (groupId && (!outLeg || !inLeg)) return "not_found";
  if (input.fromAccountId === input.toAccountId) return "same_account";
  const from = accRows.find((a) => a.id === input.fromAccountId);
  const to = accRows.find((a) => a.id === input.toAccountId);
  if (!from) return "from_invalid";
  if (!to) return "to_invalid";
  if (from.archivedAt !== null && (!outLeg || outLeg.accountId !== from.id)) {
    return "from_archived";
  }
  if (to.archivedAt !== null && (!inLeg || inLeg.accountId !== to.id)) return "to_archived";
  if (from.currency !== input.fromCurrency || to.currency !== input.toCurrency) {
    return "currency_changed";
  }
  if (input.fromCurrency === input.toCurrency && input.amountOutMinor !== input.amountInMinor) {
    return "amount_mismatch";
  }
  return "conflict";
}

export async function createTransfer(
  userId: string,
  input: TransferInput,
): Promise<TransferMutationResult> {
  const groupId = randomUUID();
  const res = await getDb().execute(insertTransferSql(userId, groupId, input));
  if ((res.rows as { id: string }[]).length === 2) return { ok: true };
  return { ok: false, reason: await diagnoseTransfer(userId, input) };
}

export async function updateTransfer(
  userId: string,
  groupId: string,
  input: TransferInput,
): Promise<TransferMutationResult> {
  const res = await getDb().execute(updateTransferSql(userId, groupId, input));
  if ((res.rows as { id: string }[]).length === 2) return { ok: true };
  return { ok: false, reason: await diagnoseTransfer(userId, input, groupId) };
}

export async function deleteTransfer(
  userId: string,
  groupId: string,
): Promise<TransferMutationResult> {
  const rows = await deleteTransferQuery(userId, groupId);
  return rows.length > 0 ? { ok: true } : { ok: false, reason: "not_found" };
}
