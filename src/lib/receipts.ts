import { z } from "zod";
import { decodeCursor, encodeCursor, formatTransactionDate } from "./transactions";

export const RECEIPTS_PAGE_SIZE = 50;

export const RECEIPT_PAYMENT_METHODS = ["card", "cash", "other"] as const;
export type ReceiptPaymentMethodValue = (typeof RECEIPT_PAYMENT_METHODS)[number];
export const RECEIPT_PAYMENT_METHOD_LABELS: Record<ReceiptPaymentMethodValue, string> = {
  card: "Tarjeta",
  cash: "Efectivo",
  other: "Otro",
};

export const receiptIdSchema = z.uuid({ error: "Ticket inválido." });

export type ReceiptCursor = { purchasedOn: string; id: string };

export type ReceiptListItem = {
  id: string;
  merchant: string;
  purchasedOn: string; // "YYYY-MM-DD"
  purchasedTime: string | null; // "HH:MM:SS"
  totalMinor: number;
  currency: string;
  storeCode: string;
  transactionId: string | null;
  lineCount: number;
  units: number;
};

export type ReceiptLine = {
  lineNo: number;
  description: string;
  productKey: string;
  quantity: number;
  weightG: number | null;
  unitPriceMinor: number | null;
  totalMinor: number;
  vatRateBp: number | null;
};

export type ReceiptLink = { transactionId: string; occurredAt: string; accountName: string };

export type ReceiptDetail = {
  id: string;
  merchant: string;
  purchasedOn: string;
  purchasedTime: string | null;
  totalMinor: number;
  currency: string;
  storeCode: string;
  paymentMethod: ReceiptPaymentMethodValue;
  link: ReceiptLink | null; // null = «Sin movimiento enlazado»
  items: ReceiptLine[]; // ordenadas por lineNo
};

export function encodeReceiptCursor(c: ReceiptCursor): string {
  return encodeCursor({ occurredAt: c.purchasedOn, id: c.id });
}

export function decodeReceiptCursor(raw: string | undefined): ReceiptCursor | null {
  const c = decodeCursor(raw);
  return c ? { purchasedOn: c.occurredAt, id: c.id } : null;
}

export function buildTicketsHref(cursor?: ReceiptCursor | null): string {
  const qs = new URLSearchParams();
  if (cursor) qs.set("cursor", encodeReceiptCursor(cursor));
  const s = qs.toString();
  return s ? `/tickets?${s}` : "/tickets";
}

const MERCHANT_LABELS: Record<string, string> = { mercadona: "Mercadona" };

export function merchantLabel(merchant: string): string {
  if (Object.prototype.hasOwnProperty.call(MERCHANT_LABELS, merchant)) {
    return MERCHANT_LABELS[merchant];
  }
  return merchant.charAt(0).toUpperCase() + merchant.slice(1);
}

export function paymentMethodLabel(m: string): string {
  if (Object.prototype.hasOwnProperty.call(RECEIPT_PAYMENT_METHOD_LABELS, m)) {
    return RECEIPT_PAYMENT_METHOD_LABELS[m as ReceiptPaymentMethodValue];
  }
  return "Otro";
}

export function formatReceiptTime(t: string | null): string | null {
  return t ? t.slice(0, 5) : null;
}

export function formatReceiptDate(iso: string): string {
  return formatTransactionDate(iso);
}

const WEIGHT_FORMAT = new Intl.NumberFormat("es-CL", {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});

export function formatWeightKg(weightG: number): string {
  return `${WEIGHT_FORMAT.format(weightG / 1000)} kg`;
}

export function pluralize(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
