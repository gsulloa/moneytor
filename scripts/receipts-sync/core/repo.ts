// Todas las consultas reciben `userId` (de --email vía findUserIdByEmail de bank-sync); nunca de Gmail ni del ticket.
import { and, asc, eq, gte, inArray, isNull, lte, notExists, sql } from "drizzle-orm";
import { accounts, receipts, transactions } from "../../../src/db/schema.ts";
import type {
  LinkCandidate,
  LinkableReceipt,
  ReceiptMerchantId,
} from "../../../src/lib/receipt-formats/index.ts";
import { RECEIPT_LINK_ACCOUNT_TYPES } from "../../../src/lib/receipt-formats/index.ts";
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { BankSyncError } from "../../bank-sync/core/errors.ts";

function dbError(): BankSyncError {
  // Sin el mensaje original: puede traer la URL de la base.
  return new BankSyncError("db", "Error al consultar la base de datos.");
}

export async function findLatestPurchasedOn(
  db: ScriptDb,
  userId: string,
  merchant: ReceiptMerchantId,
): Promise<string | null> {
  try {
    const rows = await db
      .select({ latest: sql<string | null>`max(${receipts.purchasedOn})::text` })
      .from(receipts)
      .where(and(eq(receipts.userId, userId), eq(receipts.merchant, merchant)));
    return rows[0]?.latest ?? null;
  } catch {
    throw dbError();
  }
}

export async function findExistingExternalIds(
  db: ScriptDb,
  userId: string,
  merchant: ReceiptMerchantId,
  externalIds: string[],
): Promise<Set<string>> {
  if (externalIds.length === 0) return new Set();
  try {
    const rows = await db
      .select({ externalId: receipts.externalId })
      .from(receipts)
      .where(
        and(
          eq(receipts.userId, userId),
          eq(receipts.merchant, merchant),
          inArray(receipts.externalId, externalIds),
        ),
      );
    return new Set(rows.map((r) => r.externalId));
  } catch {
    throw dbError();
  }
}

export type UnlinkedReceipt = LinkableReceipt & { receiptId: string; storeCode: string };

/** Tickets del comercio sin enlace con purchased_on >= from (reintento de enlace). */
export async function findUnlinkedReceipts(
  db: ScriptDb,
  userId: string,
  merchant: ReceiptMerchantId,
  from: string,
): Promise<UnlinkedReceipt[]> {
  try {
    const rows = await db
      .select({
        id: receipts.id,
        externalId: receipts.externalId,
        storeCode: receipts.storeCode,
        purchasedOn: receipts.purchasedOn,
        totalMinor: receipts.totalMinor,
        currency: receipts.currency,
        paymentMethod: receipts.paymentMethod,
      })
      .from(receipts)
      .where(
        and(
          eq(receipts.userId, userId),
          eq(receipts.merchant, merchant),
          isNull(receipts.transactionId),
          gte(receipts.purchasedOn, from),
        ),
      )
      .orderBy(asc(receipts.purchasedOn), asc(receipts.id));
    return rows.map((r) => ({
      receiptId: r.id,
      externalId: r.externalId,
      storeCode: r.storeCode,
      purchasedOn: r.purchasedOn,
      totalMinor: r.totalMinor,
      currency: r.currency,
      paymentMethod: r.paymentMethod,
    }));
  } catch {
    throw dbError();
  }
}

/**
 * Ventana de movimientos candidatos (SQL de docs/receipts.md §6): gastos de bank/credit_card sin
 * ticket, en todas las monedas (planReceiptLinks separa exacto y tipo de cambio).
 */
export async function findLinkCandidates(
  db: ScriptDb,
  userId: string,
  from: string,
  to: string,
): Promise<LinkCandidate[]> {
  try {
    const rows = await db
      .select({
        id: transactions.id,
        occurredAt: transactions.occurredAt,
        amountMinor: transactions.amountMinor,
        note: transactions.note,
        type: transactions.type,
        accountId: accounts.id,
        accountName: accounts.name,
        accountType: accounts.type,
        currency: accounts.currency,
      })
      .from(transactions)
      .innerJoin(
        accounts,
        and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)),
      )
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.type, "expense"),
          isNull(transactions.duplicateOf),
          inArray(accounts.type, [...RECEIPT_LINK_ACCOUNT_TYPES] as ("bank" | "credit_card")[]),
          gte(transactions.occurredAt, from),
          lte(transactions.occurredAt, to),
          notExists(
            db
              .select({ one: sql`1` })
              .from(receipts)
              .where(and(eq(receipts.userId, userId), eq(receipts.transactionId, transactions.id))),
          ),
        ),
      )
      .orderBy(asc(transactions.occurredAt), asc(transactions.id));
    // La consulta ya excluye los enlazados (not exists); planReceiptLinks lo revalida.
    return rows.map((r) => ({ ...r, linked: false }));
  } catch {
    throw dbError();
  }
}
