import { z } from "zod";
import type { BudgetListItem } from "./budgets";
import { customRange, monthsBackStart, type PeriodRange } from "./periods";
import { PRODUCT_KEY_MAX } from "./receipt-formats/product-key";
import {
  decodeCursor,
  encodeCursor,
  formatTransactionDate,
  isoDateSchema,
  transactionIdSchema,
} from "./transactions";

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

export type ReceiptLink = {
  transactionId: string;
  occurredAt: string;
  accountName: string;
  accountCurrency: string;
  fxRateMicro: number | null; // tasa implícita × 10^6; null = enlace en la misma moneda
};

export type ReceiptLinkOption = {
  transactionId: string;
  occurredAt: string; // YYYY-MM-DD
  accountName: string;
  currency: string; // moneda de la cuenta
  amountMinor: number;
  note: string | null;
  fxRateMicro: number | null; // null = misma moneda
};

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
  linkOptions: ReceiptLinkOption[]; // vacío si hay enlace, efectivo o sin candidatos
  items: ReceiptLine[]; // ordenadas por lineNo
};

export const linkReceiptInputSchema = z.strictObject({
  receiptId: receiptIdSchema,
  transactionId: transactionIdSchema,
});
export const unlinkReceiptInputSchema = z.strictObject({ receiptId: receiptIdSchema });

export type ReceiptLinkFailure =
  | "receipt_not_found"
  | "already_linked"
  | "cash"
  | "transaction_not_found"
  | "not_candidate"
  | "transaction_taken"
  | "duplicate"
  | "not_linked"
  | "conflict";

export const RECEIPT_LINK_FAILURE_MESSAGES: Record<ReceiptLinkFailure, string> = {
  receipt_not_found: "Este ticket no existe.",
  already_linked: "Este ticket ya está enlazado. Desenlázalo primero.",
  cash: "Los tickets pagados en efectivo no se enlazan con un movimiento.",
  transaction_not_found: "Ese movimiento ya no existe.",
  not_candidate:
    "Ese movimiento no calza con el ticket (monto, fecha, cuenta o glosa). Recarga la página.",
  transaction_taken: "Ese movimiento ya tiene otro ticket enlazado.",
  duplicate: "Ese movimiento está marcado como duplicado y no se puede enlazar a un ticket.",
  not_linked: "Este ticket ya no está enlazado.",
  conflict: "Los datos cambiaron mientras guardabas. Recarga la página e intenta de nuevo.",
};

export type ReceiptLinkActionResult = { ok: true; message: string } | { ok: false; message: string };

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

// --- R6: análisis (docs/receipts.md §7.2, §7.4, §7.5) ---

export const RECEIPT_SUMMARY_MONTHS = 12;
export const PRODUCT_RANKING_LIMIT = 50;
export const PRODUCT_PRICE_POINTS_LIMIT = 100;
export const PRODUCT_ORDERS = ["gasto", "frecuencia"] as const;
export type ProductOrder = (typeof PRODUCT_ORDERS)[number];

export type ReceiptMonthRow = {
  month: string; // "YYYY-MM"
  currency: string;
  spentMinor: number;
  visits: number;
  avgTicketMinor: number;
  maxSpentMinor: number; // máximo mensual de la moneda (de SQL), para escalar barras
};

export type ProductRankingRow = {
  productKey: string;
  description: string;
  currency: string;
  spentMinor: number;
  visits: number;
  units: number;
  weightG: number | null;
};

export type ProductPricePoint = {
  purchasedOn: string;
  receiptId: string;
  currency: string;
  description: string;
  quantity: number;
  weightG: number | null;
  priceMinor: number;
  perKg: boolean;
  totalMinor: number;
};

export type ProductMonthRow = {
  month: string;
  currency: string;
  spentMinor: number;
  units: number;
  maxSpentMinor: number;
};

export type ProductHistory = {
  points: ProductPricePoint[]; // ascendente por fecha (purchased_on, receipt_id)
  perKgCount: number; // de SQL, sobre los ≤100 puntos
  pointCount: number; // de SQL
  months: ProductMonthRow[]; // desc por mes
};

export const productKeySchema = z
  .string()
  .min(1)
  .max(PRODUCT_KEY_MAX)
  .regex(/^[A-Z0-9 ]+$/);

/** Decodifica (try/catch) y valida. null si no es una clave válida. */
export function parseProductKeyParam(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const r = productKeySchema.safeParse(decoded);
  return r.success ? r.data : null;
}

const productsParamsSchema = z.object({
  orden: z.enum(PRODUCT_ORDERS).catch("gasto"),
  desde: isoDateSchema.optional().catch(undefined),
  hasta: isoDateSchema.optional().catch(undefined),
});

export type ProductsParams = {
  orden: ProductOrder;
  range: PeriodRange;
  isDefaultRange: boolean;
};

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function parseProductsSearchParams(
  raw: Record<string, string | string[] | undefined>,
  today: string,
): ProductsParams {
  const parsed = productsParamsSchema.parse({
    orden: first(raw.orden),
    desde: first(raw.desde),
    hasta: first(raw.hasta),
  });
  const custom = parsed.desde && parsed.hasta ? customRange(parsed.desde, parsed.hasta) : null;
  if (custom) return { orden: parsed.orden, range: custom, isDefaultRange: false };
  return {
    orden: parsed.orden,
    range: { start: monthsBackStart(today, RECEIPT_SUMMARY_MONTHS), end: today },
    isDefaultRange: true,
  };
}

export function productHref(key: string): string {
  return `/tickets/productos/${encodeURIComponent(key)}`;
}

export function productsHref(p: { orden: ProductOrder; range?: PeriodRange | null }): string {
  const qs = new URLSearchParams();
  if (p.orden !== "gasto") qs.set("orden", p.orden);
  if (p.range) {
    qs.set("desde", p.range.start);
    qs.set("hasta", p.range.end);
  }
  const s = qs.toString();
  return s ? `/tickets/productos?${s}` : "/tickets/productos";
}

const MONTH_LABEL_FORMAT = new Intl.DateTimeFormat("es-CL", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** "2026-11" → "nov 2026" */
export function formatMonthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return MONTH_LABEL_FORMAT.format(new Date(Date.UTC(y, m - 1, 1)));
}

/** Lookup (no agrega): para cada clave de mes, la fila de esa moneda o null. */
export function monthBarSlots<T extends { month: string; currency: string }>(
  keys: string[],
  rows: T[],
  currency: string,
): { month: string; row: T | null }[] {
  return keys.map((month) => ({
    month,
    row: rows.find((r) => r.month === month && r.currency === currency) ?? null,
  }));
}

/** Presupuesto mensual «Comida»; prefiere EUR (tickets de Mercadona), si no cualquier moneda. */
export function findFoodBudget(budgets: BudgetListItem[]): BudgetListItem | null {
  const food = budgets.filter(
    (b) => b.categoryName.toLowerCase() === "comida" && b.period === "monthly",
  );
  return food.find((b) => b.currency === "EUR") ?? food[0] ?? null;
}
