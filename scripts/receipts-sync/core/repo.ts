// Todas las consultas reciben `userId` (de --email vía findUserIdByEmail de bank-sync); nunca de Gmail ni del ticket.
import { and, eq, inArray, sql } from "drizzle-orm";
import { receipts } from "../../../src/db/schema.ts";
import type { ReceiptMerchantId } from "../../../src/lib/receipt-formats/index.ts";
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
