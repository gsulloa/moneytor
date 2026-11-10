// Tipos del registro de formatos de tickets de compra (docs/receipts.md §3).
export type ReceiptMerchantId = "mercadona";
export type ReceiptRow = { y: number; cells: { x: number; text: string }[]; text: string };
export type ReceiptTextItem = { str: string; x: number; y: number };
export type ReceiptPaymentMethod = "card" | "cash" | "other";
export type ParsedReceiptItem = {
  lineNo: number; // 1-based, orden del ticket
  description: string; // como viene, NFC, espacios colapsados
  productKey: string;
  quantity: number; // entero ≥ 1 (granel: 1)
  weightG: number | null; // granel
  unitPriceMinor: number | null; // por unidad o por kg; null si el ticket no lo trae
  totalMinor: number; // > 0
  vatRateBp: number | null;
};
export type ParsedReceipt = {
  merchant: ReceiptMerchantId;
  externalId: string; // FACTURA SIMPLIFICADA
  storeCode: string; // primer bloque de la factura
  purchasedOn: string; // YYYY-MM-DD
  purchasedTime: string | null; // HH:MM
  currency: "EUR";
  totalMinor: number;
  paymentMethod: ReceiptPaymentMethod;
  items: ParsedReceiptItem[];
};
export type ReceiptParseResult =
  | { ok: true; receipt: ParsedReceipt }
  | { ok: false; errors: string[] }; // máx. 5, en español, sin datos sensibles
export type ReceiptFormat = {
  id: ReceiptMerchantId;
  label: string; // "Mercadona"
  currency: "EUR";
  attachmentNameRe: RegExp; // prefiltro del nombre del adjunto
  bankNoteRe: RegExp; // /MERCADONA/ sobre transactions.note normalizada
  parse(rows: ReceiptRow[], today: string): ReceiptParseResult;
};
