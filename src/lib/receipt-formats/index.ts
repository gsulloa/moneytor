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
  RECEIPT_FX_BAND_BP,
  RECEIPT_FX_CLEAR_GAP_BP,
  RECEIPT_FX_FALLBACK_RATE_MICRO,
  RECEIPT_FX_MIN_UNIQUE,
  RECEIPT_LINK_ACCOUNT_TYPES,
  RECEIPT_MANUAL_SCAN_LIMIT,
  RECEIPT_MATCH_WINDOW_DAYS,
  RECEIPT_RELINK_LOOKBACK_DAYS,
  checkManualLink,
  fxPairKey,
  isFxLinkCandidate,
  isLinkCandidate,
  linkCounts,
  manualLinkOptions,
  planReceiptLinks,
} from "./match.ts";
export {
  RECEIPT_FX_RATE_SCALE,
  formatFxRate,
  formatFxRateOn,
  implicitRateMicro,
} from "./fx.ts";
export type {
  LinkCandidate,
  LinkCounts,
  LinkableReceipt,
  ManualLinkCheck,
  ManualLinkOption,
  ReceiptLinkDecision,
} from "./match.ts";

export const RECEIPT_FORMATS: Record<ReceiptMerchantId, ReceiptFormat> = { mercadona };

export function getReceiptFormat(id: ReceiptMerchantId): ReceiptFormat {
  return RECEIPT_FORMATS[id];
}
