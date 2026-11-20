// Escritura atómica de receipts-sync: una transacción por corrida (todo o nada).
// Toda sentencia filtra por user_id; el enlace revalida usuario, tipo y monto en el WHERE; en otra moneda,
// el monto del movimiento usado para calcular la tasa.
import { and, eq, isNull, sql } from "drizzle-orm";
import { imports, receiptItems, receipts } from "../../../src/db/schema.ts";
import { RECEIPTS_SYNC_IMPORT_PREFIX } from "../../../src/lib/import.ts";
import { UNIQUE_VIOLATION, pgErrorCode } from "../../../src/lib/pg-errors.ts";
import type { ParsedReceipt, ReceiptMerchantId } from "../../../src/lib/receipt-formats/index.ts";
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { BankSyncError } from "../../bank-sync/core/errors.ts";

export type ReceiptLinkWrite = {
  externalId: string;
  receiptId: string | null; // null = ticket nuevo de esta corrida
  transactionId: string;
  fxRateMicro: number | null; // null = enlace exacto en la misma moneda
  txAmountMinor: number; // monto del movimiento con el que se calculó la tasa
};
export type ReceiptCommitResult = { importId: string | null; created: number; linked: number };

const ITEMS_BATCH = 1000; // 10 columnas × 1000 < 65535 parámetros

export async function commitReceipts(
  db: ScriptDb,
  userId: string,
  merchant: ReceiptMerchantId,
  range: { since: string; until: string },
  creates: ParsedReceipt[],
  links: ReceiptLinkWrite[],
): Promise<ReceiptCommitResult> {
  if (creates.length === 0 && links.length === 0) {
    return { importId: null, created: 0, linked: 0 };
  }
  try {
    return await db.transaction(async (tx) => {
      let importId: string | null = null;
      const newIds = new Map<string, string>();
      if (creates.length > 0) {
        const [imp] = await tx
          .insert(imports)
          .values({
            userId,
            fileName: `${RECEIPTS_SYNC_IMPORT_PREFIX}${merchant} ${range.since}..${range.until}`,
            rowCount: creates.length,
          })
          .returning({ id: imports.id });
        importId = imp.id;
        const returned = await tx
          .insert(receipts)
          .values(
            creates.map((r) => ({
              userId,
              merchant,
              externalId: r.externalId,
              storeCode: r.storeCode,
              purchasedOn: r.purchasedOn,
              purchasedTime: r.purchasedTime,
              totalMinor: r.totalMinor,
              currency: r.currency,
              paymentMethod: r.paymentMethod,
              importId,
              transactionId: null,
            })),
          )
          .onConflictDoNothing({
            target: [receipts.userId, receipts.merchant, receipts.externalId],
          })
          .returning({ id: receipts.id, externalId: receipts.externalId });
        if (returned.length !== creates.length) {
          throw new BankSyncError(
            "conflict",
            "Otra corrida ya guardó alguno de estos tickets. No se escribió nada; vuelve a correr.",
          );
        }
        for (const r of returned) newIds.set(r.externalId, r.id);

        const itemRows = creates.flatMap((r) =>
          r.items.map((it) => ({
            userId,
            receiptId: newIds.get(r.externalId) as string,
            lineNo: it.lineNo,
            description: it.description,
            productKey: it.productKey,
            quantity: it.quantity,
            weightG: it.weightG,
            unitPriceMinor: it.unitPriceMinor,
            totalMinor: it.totalMinor,
            vatRateBp: it.vatRateBp,
          })),
        );
        let inserted = 0;
        for (let i = 0; i < itemRows.length; i += ITEMS_BATCH) {
          const res = await tx
            .insert(receiptItems)
            .values(itemRows.slice(i, i + ITEMS_BATCH))
            .returning({ id: receiptItems.id });
          inserted += res.length;
        }
        if (inserted !== itemRows.length) {
          throw new BankSyncError("db", "No se insertaron todas las líneas. No se escribió nada.");
        }
      }

      for (const l of links) {
        const id = l.receiptId ?? newIds.get(l.externalId);
        if (id === undefined) {
          throw new BankSyncError(
            "conflict",
            "Un ticket a enlazar no se encontró durante la corrida. No se escribió nada; vuelve a correr.",
          );
        }
        const amountCond =
          l.fxRateMicro === null
            ? sql`t.amount_minor = ${receipts.totalMinor} and a.currency = ${receipts.currency}`
            : sql`t.amount_minor = ${l.txAmountMinor} and a.currency <> ${receipts.currency}`;
        const updated = await tx
          .update(receipts)
          .set({ transactionId: l.transactionId, fxRateMicro: l.fxRateMicro, updatedAt: sql`now()` })
          .where(
            and(
              eq(receipts.id, id),
              eq(receipts.userId, userId),
              eq(receipts.merchant, merchant),
              isNull(receipts.transactionId),
              sql`exists (select 1 from transactions t
                          join accounts a on a.id = t.account_id and a.user_id = ${userId}
                          where t.id = ${l.transactionId} and t.user_id = ${userId}
                            and t.duplicate_of is null
                            and t.type = 'expense' and a.type in ('bank', 'credit_card')
                            and ${amountCond})`,
            ),
          )
          .returning({ id: receipts.id });
        if (updated.length === 0) {
          throw new BankSyncError(
            "conflict",
            "Un movimiento a enlazar cambió durante la corrida. No se escribió nada; vuelve a correr.",
          );
        }
      }
      return { importId, created: creates.length, linked: links.length };
    });
  } catch (e) {
    if (e instanceof BankSyncError) throw e;
    if (pgErrorCode(e) === UNIQUE_VIOLATION) {
      throw new BankSyncError(
        "conflict",
        "Otra corrida ya guardó o enlazó alguno de estos tickets. No se escribió nada; vuelve a correr.",
      );
    }
    // Drizzle envuelve el error del driver; el mensaje útil está en `cause`.
    const cause = (e as { cause?: unknown }).cause;
    const message =
      cause instanceof Error ? cause.message : e instanceof Error ? e.message : String(e);
    throw new BankSyncError("db", `Error de base de datos; no se escribió nada: ${message}`);
  }
}
