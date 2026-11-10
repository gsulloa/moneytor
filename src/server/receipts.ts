import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { receiptPaymentMethod } from "../db/schema";
import {
  RECEIPT_PAYMENT_METHODS,
  RECEIPTS_PAGE_SIZE,
  receiptIdSchema,
  type ReceiptCursor,
  type ReceiptDetail,
  type ReceiptLine,
  type ReceiptListItem,
  type ReceiptPaymentMethodValue,
} from "../lib/receipts";
import { rowsOf } from "./bank-imports";

// Lecturas de tickets (docs/receipts.md §7.2–7.3). SQL builder exportado + mapper puro,
// como bank-imports.ts. Toda query filtra por user_id; los items se leen solo del ticket
// validado y del mismo usuario.

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const paymentMethodsInSync: Same<
  (typeof receiptPaymentMethod.enumValues)[number],
  ReceiptPaymentMethodValue
> = true;
void paymentMethodsInSync;

export function receiptsListSql(
  userId: string,
  cursor: ReceiptCursor | null,
  limit = RECEIPTS_PAGE_SIZE + 1,
): SQL {
  const cursorCond = cursor
    ? sql`and (r.purchased_on, r.id) < (${cursor.purchasedOn}::date, ${cursor.id}::uuid)`
    : sql``;
  return sql`
    select r.id, r.merchant, r.purchased_on::text as purchased_on, r.purchased_time::text as purchased_time,
           r.total_minor::text as total_minor, r.currency, r.store_code, r.transaction_id,
           count(i.id)::int as line_count, coalesce(sum(i.quantity), 0)::int as units
    from receipts r
    left join receipt_items i on i.receipt_id = r.id and i.user_id = ${userId}::uuid
    where r.user_id = ${userId}::uuid
      ${cursorCond}
    group by r.id
    order by r.purchased_on desc, r.id desc
    limit ${limit}
  `;
}

export function mapReceiptListRow(r: Record<string, unknown>): ReceiptListItem {
  return {
    id: String(r.id),
    merchant: String(r.merchant),
    purchasedOn: String(r.purchased_on),
    purchasedTime: r.purchased_time == null ? null : String(r.purchased_time),
    totalMinor: Number(r.total_minor),
    currency: String(r.currency),
    storeCode: String(r.store_code),
    transactionId: r.transaction_id == null ? null : String(r.transaction_id),
    lineCount: Number(r.line_count),
    units: Number(r.units),
  };
}

export async function listReceipts(
  userId: string,
  cursor: ReceiptCursor | null,
): Promise<{ items: ReceiptListItem[]; nextCursor: ReceiptCursor | null }> {
  const res = await getDb().execute(receiptsListSql(userId, cursor));
  const rows = rowsOf(res).map(mapReceiptListRow);
  const hasMore = rows.length > RECEIPTS_PAGE_SIZE;
  const page = rows.slice(0, RECEIPTS_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page,
    nextCursor: hasMore && last ? { purchasedOn: last.purchasedOn, id: last.id } : null,
  };
}

export function receiptDetailSql(userId: string, id: string): SQL {
  return sql`
    select r.id, r.merchant, r.purchased_on::text as purchased_on, r.purchased_time::text as purchased_time,
           r.total_minor::text as total_minor, r.currency, r.store_code, r.payment_method::text as payment_method,
           t.id as transaction_id, t.occurred_at::text as tx_occurred_at, a.name as account_name,
           coalesce(json_agg(json_build_object(
             'lineNo', i.line_no, 'description', i.description, 'productKey', i.product_key,
             'quantity', i.quantity, 'weightG', i.weight_g,
             'unitPriceMinor', i.unit_price_minor::text, 'totalMinor', i.total_minor::text,
             'vatRateBp', i.vat_rate_bp) order by i.line_no) filter (where i.id is not null), '[]') as items
    from receipts r
    left join transactions t on t.id = r.transaction_id and t.user_id = ${userId}::uuid
    left join accounts a on a.id = t.account_id and a.user_id = ${userId}::uuid
    left join receipt_items i on i.receipt_id = r.id and i.user_id = ${userId}::uuid
    where r.id = ${id}::uuid and r.user_id = ${userId}::uuid
    group by r.id, t.id, a.id
  `;
}

function numOrNull(v: unknown): number | null {
  return v == null ? null : Number(v);
}

export function mapReceiptDetailRow(r: Record<string, unknown>): ReceiptDetail {
  const raw: unknown = typeof r.items === "string" ? JSON.parse(r.items) : r.items;
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const items: ReceiptLine[] = list.map((it) => ({
    lineNo: Number(it.lineNo),
    description: String(it.description),
    productKey: String(it.productKey),
    quantity: Number(it.quantity),
    weightG: numOrNull(it.weightG),
    unitPriceMinor: numOrNull(it.unitPriceMinor),
    totalMinor: Number(it.totalMinor),
    vatRateBp: numOrNull(it.vatRateBp),
  }));
  const pm = String(r.payment_method);
  const paymentMethod = (RECEIPT_PAYMENT_METHODS as readonly string[]).includes(pm)
    ? (pm as ReceiptPaymentMethodValue)
    : "other";
  return {
    id: String(r.id),
    merchant: String(r.merchant),
    purchasedOn: String(r.purchased_on),
    purchasedTime: r.purchased_time == null ? null : String(r.purchased_time),
    totalMinor: Number(r.total_minor),
    currency: String(r.currency),
    storeCode: String(r.store_code),
    paymentMethod,
    link: r.transaction_id
      ? {
          transactionId: String(r.transaction_id),
          occurredAt: String(r.tx_occurred_at),
          accountName: String(r.account_name ?? ""),
        }
      : null,
    items,
  };
}

export async function getReceiptDetail(
  userId: string,
  id: string,
): Promise<ReceiptDetail | null> {
  if (!receiptIdSchema.safeParse(id).success) return null;
  const res = await getDb().execute(receiptDetailSql(userId, id));
  const row = rowsOf(res)[0];
  return row ? mapReceiptDetailRow(row) : null;
}
