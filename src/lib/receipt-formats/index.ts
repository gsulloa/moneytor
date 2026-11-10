// Registro de formatos de tickets de compra (puro: lo corren la CLI y node --test).
import { mercadona } from "./mercadona.ts";
import type { ReceiptFormat, ReceiptMerchantId } from "./types.ts";

export type {
  ParsedReceipt,
  ParsedReceiptItem,
  ReceiptFormat,
  ReceiptMerchantId,
  ReceiptParseResult,
  ReceiptPaymentMethod,
  ReceiptRow,
  ReceiptTextItem,
} from "./types.ts";
export { groupTextItems } from "./rows.ts";
export { productKey } from "./product-key.ts";
export {
  RECEIPT_LINK_ACCOUNT_TYPES,
  RECEIPT_MATCH_WINDOW_DAYS,
  RECEIPT_RELINK_LOOKBACK_DAYS,
  isLinkCandidate,
  linkCounts,
  planReceiptLinks,
} from "./match.ts";
export type {
  LinkCandidate,
  LinkCounts,
  LinkableReceipt,
  ReceiptLinkDecision,
} from "./match.ts";

export const RECEIPT_FORMATS: Record<ReceiptMerchantId, ReceiptFormat> = { mercadona };

export function getReceiptFormat(id: ReceiptMerchantId): ReceiptFormat {
  return RECEIPT_FORMATS[id];
}
