import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { notDuplicateSql } from "../db/duplicate-sql";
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
  type ReceiptLinkFailure,
  type ReceiptLinkOption,
  type ReceiptListItem,
  type ReceiptMonthRow,
  type ReceiptPaymentMethodValue,
} from "../lib/receipts";
import { transactionIdSchema } from "../lib/transactions";
import type { PeriodRange } from "../lib/periods";
import {
  RECEIPT_FORMATS,
  RECEIPT_MANUAL_SCAN_LIMIT,
  RECEIPT_MATCH_WINDOW_DAYS,
  checkManualLink,
  manualLinkOptions,
  type LinkCandidate,
  type ReceiptFormat,
  type ReceiptMerchantId,
} from "../lib/receipt-formats";
import { rowsOf } from "./bank-imports";
import { UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";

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
           coalesce((
             select json_agg(json_build_object(
               'lineNo', i.line_no, 'description', i.description, 'productKey', i.product_key,
               'quantity', i.quantity, 'weightG', i.weight_g,
               'unitPriceMinor', i.unit_price_minor::text, 'totalMinor', i.total_minor::text,
               'vatRateBp', i.vat_rate_bp) order by i.line_no)
             from receipt_items i
             where i.receipt_id = r.id and i.user_id = ${userId}::uuid
           ), '[]'::json) as items,
           coalesce((
             select json_agg(json_build_object(
               'id', c.id, 'occurredAt', c.occurred_at, 'amountMinor', c.amount_minor, 'note', c.note,
               'type', c.type, 'accountId', c.account_id, 'accountName', c.account_name,
               'accountType', c.account_type, 'currency', c.currency) order by c.occurred_at, c.id)
             from (
               select ct.id, ct.occurred_at::text as occurred_at, ct.amount_minor::text as amount_minor,
                      ct.note, ct.type::text as type, ca.id as account_id, ca.name as account_name,
                      ca.type::text as account_type, ca.currency::text as currency
               from transactions ct
               join accounts ca on ca.id = ct.account_id and ca.user_id = ${userId}::uuid
               where r.transaction_id is null and r.payment_method <> 'cash'
                 and ct.user_id = ${userId}::uuid
                 and ${notDuplicateSql("ct")}
                 and ct.type = 'expense'
                 and ca.type in ('bank', 'credit_card')
                 and ct.occurred_at between r.purchased_on - ${RECEIPT_MATCH_WINDOW_DAYS}::int
                                        and r.purchased_on + ${RECEIPT_MATCH_WINDOW_DAYS}::int
                 and (ca.currency <> r.currency or ct.amount_minor = r.total_minor)
                 and not exists (select 1 from receipts r2
                                 where r2.user_id = ${userId}::uuid and r2.transaction_id = ct.id)
               order by ct.occurred_at, ct.id
               limit ${RECEIPT_MANUAL_SCAN_LIMIT}
             ) c
           ), '[]'::json) as candidates
    from receipts r
    left join transactions t on t.id = r.transaction_id and t.user_id = ${userId}::uuid
    left join accounts a on a.id = t.account_id and a.user_id = ${userId}::uuid
    where r.id = ${id}::uuid and r.user_id = ${userId}::uuid
  `;
}

function jsonRows(v: unknown): Record<string, unknown>[] {
  const raw: unknown = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

function receiptFormatOf(merchant: string): ReceiptFormat | null {
  return Object.prototype.hasOwnProperty.call(RECEIPT_FORMATS, merchant)
    ? RECEIPT_FORMATS[merchant as ReceiptMerchantId]
    : null;
}

function numOrNull(v: unknown): number | null {
  return v == null ? null : Number(v);
}

export function mapReceiptDetailRow(r: Record<string, unknown>): ReceiptDetail {
  const items: ReceiptLine[] = jsonRows(r.items).map((it) => ({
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
  const id = String(r.id);
  const merchant = String(r.merchant);
  const purchasedOn = String(r.purchased_on);
  const totalMinor = Number(r.total_minor);
  const currency = String(r.currency);
  const format = receiptFormatOf(merchant);
  let linkOptions: ReceiptLinkOption[] = [];
  if (!r.transaction_id && format) {
    const candidates: LinkCandidate[] = jsonRows(r.candidates).map((c) => ({
      id: String(c.id),
      occurredAt: String(c.occurredAt),
      amountMinor: Number(c.amountMinor),
      note: c.note == null ? null : String(c.note),
      type: String(c.type),
      accountId: String(c.accountId),
      accountName: String(c.accountName),
      accountType: String(c.accountType),
      currency: String(c.currency),
      linked: false,
    }));
    linkOptions = manualLinkOptions(
      { externalId: id, receiptId: id, purchasedOn, totalMinor, currency, paymentMethod },
      candidates,
      format.bankNoteRe,
    ).map(({ tx, fxRateMicro }) => ({
      transactionId: tx.id,
      occurredAt: tx.occurredAt,
      accountName: tx.accountName,
      currency: tx.currency,
      amountMinor: tx.amountMinor,
      note: tx.note,
      fxRateMicro,
    }));
  }
  return {
    id,
    merchant,
    purchasedOn,
    purchasedTime: r.purchased_time == null ? null : String(r.purchased_time),
    totalMinor,
    currency,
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
    linkOptions,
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

// --- Enlace manual (#125, docs/receipts.md §6). Una sentencia por mutación (neon-http). ---

export type ReceiptLinkMutationResult = { ok: true } | { ok: false; reason: ReceiptLinkFailure };

const linkFail = (reason: ReceiptLinkFailure): ReceiptLinkMutationResult => ({ ok: false, reason });

export async function linkReceiptToTransaction(
  userId: string,
  receiptId: string,
  transactionId: string,
): Promise<ReceiptLinkMutationResult> {
  if (!receiptIdSchema.safeParse(receiptId).success) return linkFail("receipt_not_found");
  if (!transactionIdSchema.safeParse(transactionId).success) {
    return linkFail("transaction_not_found");
  }
  const db = getDb();
  const [receiptRes, txRes] = await Promise.all([
    db.execute(sql`
      select r.id, r.merchant, r.purchased_on::text as purchased_on, r.total_minor::text as total_minor,
             r.currency, r.payment_method::text as payment_method, r.transaction_id
      from receipts r
      where r.id = ${receiptId}::uuid and r.user_id = ${userId}::uuid
    `),
    db.execute(sql`
      select t.id, t.occurred_at::text as occurred_at, t.amount_minor::text as amount_minor, t.note,
             t.type::text as type, (t.duplicate_of is not null) as is_duplicate, a.id as account_id, a.name as account_name,
             a.type::text as account_type, a.currency::text as currency,
             exists (select 1 from receipts r2
                     where r2.user_id = ${userId}::uuid and r2.transaction_id = t.id) as linked
      from transactions t
      join accounts a on a.id = t.account_id and a.user_id = ${userId}::uuid
      where t.id = ${transactionId}::uuid and t.user_id = ${userId}::uuid
    `),
  ]);
  const rr = rowsOf(receiptRes)[0];
  if (!rr) return linkFail("receipt_not_found");
  const tr = rowsOf(txRes)[0];
  if (!tr) return linkFail("transaction_not_found");
  if (tr.is_duplicate === true || tr.is_duplicate === "t") return linkFail("duplicate");
  if (rr.transaction_id != null) return linkFail("already_linked");
  const format = receiptFormatOf(String(rr.merchant));
  if (!format) return linkFail("not_candidate");
  if (tr.linked === true || tr.linked === "t") return linkFail("transaction_taken");

  const pm = String(rr.payment_method);
  const paymentMethod = (RECEIPT_PAYMENT_METHODS as readonly string[]).includes(pm)
    ? (pm as ReceiptPaymentMethodValue)
    : "other";
  const txAmountMinor = Number(tr.amount_minor);
  const check = checkManualLink(
    {
      externalId: receiptId,
      receiptId,
      purchasedOn: String(rr.purchased_on),
      totalMinor: Number(rr.total_minor),
      currency: String(rr.currency),
      paymentMethod,
    },
    {
      id: String(tr.id),
      occurredAt: String(tr.occurred_at),
      amountMinor: txAmountMinor,
      note: tr.note == null ? null : String(tr.note),
      type: String(tr.type),
      accountId: String(tr.account_id),
      accountName: String(tr.account_name),
      accountType: String(tr.account_type),
      currency: String(tr.currency),
      linked: false,
    },
    format.bankNoteRe,
  );
  if (!check.ok) return linkFail(check.reason);

  // Mismo guard que `receipts-sync` (commit.ts): el índice único parcial es la garantía final.
  const fx = check.fxRateMicro;
  const amountCond =
    fx === null
      ? sql`t.amount_minor = r.total_minor and a.currency = r.currency`
      : sql`t.amount_minor = ${txAmountMinor}::bigint and a.currency <> r.currency`;
  try {
    const res = await db.execute(sql`
      update receipts r
      set transaction_id = ${transactionId}::uuid,
          fx_rate_micro = ${fx === null ? null : String(fx)}::bigint,
          updated_at = now()
      where r.id = ${receiptId}::uuid and r.user_id = ${userId}::uuid
        and r.transaction_id is null and r.payment_method <> 'cash'
        and not exists (select 1 from receipts r2
                        where r2.user_id = ${userId}::uuid and r2.transaction_id = ${transactionId}::uuid)
        and exists (select 1 from transactions t
                    join accounts a on a.id = t.account_id and a.user_id = ${userId}::uuid
                    where t.id = ${transactionId}::uuid and t.user_id = ${userId}::uuid
                      and ${notDuplicateSql("t")}
                      and t.type = 'expense' and a.type in ('bank', 'credit_card')
                      and ${amountCond})
      returning r.id
    `);
    return rowsOf(res).length > 0 ? { ok: true } : linkFail("conflict");
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return linkFail("transaction_taken");
    throw e;
  }
}

export async function unlinkReceipt(
  userId: string,
  receiptId: string,
): Promise<ReceiptLinkMutationResult> {
  if (!receiptIdSchema.safeParse(receiptId).success) return linkFail("receipt_not_found");
  const res = await getDb().execute(sql`
    update receipts
    set transaction_id = null, fx_rate_micro = null, updated_at = now()
    where id = ${receiptId}::uuid and user_id = ${userId}::uuid and transaction_id is not null
    returning id
  `);
  return rowsOf(res).length > 0 ? { ok: true } : linkFail("not_linked");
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
