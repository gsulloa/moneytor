import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { receiptPaymentMethod } from "../db/schema";
import {
  RECEIPT_PAYMENT_METHODS,
  PRODUCT_PRICE_POINTS_LIMIT,
  PRODUCT_RANKING_LIMIT,
  RECEIPTS_PAGE_SIZE,
  productKeySchema,
  receiptIdSchema,
  type ProductHistory,
  type ProductMonthRow,
  type ProductOrder,
  type ProductPricePoint,
  type ProductRankingRow,
  type ReceiptCursor,
  type ReceiptDetail,
  type ReceiptLine,
  type ReceiptListItem,
  type ReceiptMonthRow,
  type ReceiptPaymentMethodValue,
} from "../lib/receipts";
import type { PeriodRange } from "../lib/periods";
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
           r.fx_rate_micro::text as fx_rate_micro, a.currency as account_currency,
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
          accountCurrency: String(r.account_currency ?? ""),
          fxRateMicro: numOrNull(r.fx_rate_micro),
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

// --- R6: análisis (docs/receipts.md §7.2, §7.4, §7.5). Agregaciones en SQL; el JS solo mapea. ---

export function receiptMonthlySummarySql(userId: string, since: string): SQL {
  return sql`
    select to_char(r.purchased_on, 'YYYY-MM') as month, r.currency,
           sum(r.total_minor)::bigint as spent_minor,
           count(*)::int as visits,
           (sum(r.total_minor) / count(*))::bigint as avg_ticket_minor,
           (max(sum(r.total_minor)) over (partition by r.currency))::bigint as max_spent_minor
    from receipts r
    where r.user_id = ${userId}::uuid and r.purchased_on >= ${since}::date
    group by 1, 2
    order by 1 desc, 2
  `;
}

export function mapReceiptMonthRow(r: Record<string, unknown>): ReceiptMonthRow {
  return {
    month: String(r.month),
    currency: String(r.currency),
    spentMinor: Number(r.spent_minor),
    visits: Number(r.visits),
    avgTicketMinor: Number(r.avg_ticket_minor),
    maxSpentMinor: Number(r.max_spent_minor),
  };
}

export async function getReceiptMonthlySummary(
  userId: string,
  since: string,
): Promise<ReceiptMonthRow[]> {
  const res = await getDb().execute(receiptMonthlySummarySql(userId, since));
  return rowsOf(res).map(mapReceiptMonthRow);
}

export function productRankingSql(userId: string, range: PeriodRange, orden: ProductOrder): SQL {
  // Fragmento fijo elegido en TS: `orden` nunca se interpola como texto.
  const orderBy = orden === "frecuencia" ? sql`count(distinct i.receipt_id) desc, ` : sql``;
  return sql`
    select i.product_key, max(i.description) as description, r.currency,
           sum(i.total_minor)::bigint as spent_minor,
           count(distinct i.receipt_id)::int as visits,
           sum(i.quantity)::int as units,
           sum(i.weight_g)::bigint as weight_g
    from receipt_items i
    join receipts r on r.id = i.receipt_id and r.user_id = ${userId}::uuid
    where i.user_id = ${userId}::uuid
      and r.purchased_on between ${range.start}::date and ${range.end}::date
    group by i.product_key, r.currency
    order by ${orderBy} sum(i.total_minor) desc, i.product_key
    limit ${PRODUCT_RANKING_LIMIT}
  `;
}

export function mapProductRankingRow(r: Record<string, unknown>): ProductRankingRow {
  return {
    productKey: String(r.product_key),
    description: String(r.description),
    currency: String(r.currency),
    spentMinor: Number(r.spent_minor),
    visits: Number(r.visits),
    units: Number(r.units),
    weightG: numOrNull(r.weight_g),
  };
}

export async function listTopProducts(
  userId: string,
  range: PeriodRange,
  orden: ProductOrder,
): Promise<ProductRankingRow[]> {
  const res = await getDb().execute(productRankingSql(userId, range, orden));
  return rowsOf(res).map(mapProductRankingRow);
}

export function productPricePointsSql(userId: string, key: string): SQL {
  return sql`
    select p.*, (count(*) filter (where p.per_kg) over ())::int as per_kg_count,
           (count(*) over ())::int as point_count
    from (
      select r.purchased_on::text as purchased_on, r.id as receipt_id, r.currency, i.description,
             i.quantity, i.weight_g,
             coalesce(i.unit_price_minor, i.total_minor)::bigint as price_minor,
             (i.weight_g is not null) as per_kg, i.total_minor::bigint as total_minor
      from receipt_items i
      join receipts r on r.id = i.receipt_id and r.user_id = ${userId}::uuid
      where i.user_id = ${userId}::uuid and i.product_key = ${key}
      order by r.purchased_on desc, r.id desc, i.line_no desc
      limit ${PRODUCT_PRICE_POINTS_LIMIT}
    ) p
    order by p.purchased_on asc, p.receipt_id asc
  `;
}

export function productMonthlySql(userId: string, key: string, since: string): SQL {
  return sql`
    select to_char(r.purchased_on, 'YYYY-MM') as month, r.currency,
           sum(i.total_minor)::bigint as spent_minor, sum(i.quantity)::int as units,
           (max(sum(i.total_minor)) over (partition by r.currency))::bigint as max_spent_minor
    from receipt_items i
    join receipts r on r.id = i.receipt_id and r.user_id = ${userId}::uuid
    where i.user_id = ${userId}::uuid and i.product_key = ${key} and r.purchased_on >= ${since}::date
    group by 1, 2
    order by 1 desc, 2
  `;
}

export function mapProductPricePoint(r: Record<string, unknown>): ProductPricePoint {
  return {
    purchasedOn: String(r.purchased_on),
    receiptId: String(r.receipt_id),
    currency: String(r.currency),
    description: String(r.description),
    quantity: Number(r.quantity),
    weightG: numOrNull(r.weight_g),
    priceMinor: Number(r.price_minor),
    perKg: r.per_kg === true || r.per_kg === "t",
    totalMinor: Number(r.total_minor),
  };
}

export function mapProductMonthRow(r: Record<string, unknown>): ProductMonthRow {
  return {
    month: String(r.month),
    currency: String(r.currency),
    spentMinor: Number(r.spent_minor),
    units: Number(r.units),
    maxSpentMinor: Number(r.max_spent_minor),
  };
}

export async function getProductHistory(
  userId: string,
  key: string,
  since: string,
): Promise<ProductHistory | null> {
  if (!productKeySchema.safeParse(key).success) return null;
  const db = getDb();
  const [pointsRes, monthsRes] = await Promise.all([
    db.execute(productPricePointsSql(userId, key)),
    db.execute(productMonthlySql(userId, key, since)),
  ]);
  const pointRows = rowsOf(pointsRes);
  if (pointRows.length === 0) return null;
  return {
    points: pointRows.map(mapProductPricePoint),
    perKgCount: Number(pointRows[0].per_kg_count),
    pointCount: Number(pointRows[0].point_count),
    months: rowsOf(monthsRes).map(mapProductMonthRow),
  };
}
