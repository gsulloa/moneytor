// Emparejamiento ticket ↔ movimiento (docs/receipts.md §6). Puro: lo corren la CLI y node --test.
import { daysApart } from "../sync-engine/engine.ts";
import { normalizeDescription } from "../sync-engine/text.ts";
import type { ReceiptPaymentMethod } from "./types.ts";

export const RECEIPT_MATCH_WINDOW_DAYS = 2;
export const RECEIPT_RELINK_LOOKBACK_DAYS = 60;
export const RECEIPT_LINK_ACCOUNT_TYPES: readonly string[] = ["bank", "credit_card"];

export type LinkableReceipt = {
  externalId: string; // clave del ticket en la corrida
  receiptId: string | null; // null = nuevo (aún sin insertar); uuid = reintento
  purchasedOn: string; // YYYY-MM-DD
  totalMinor: number;
  currency: string;
  paymentMethod: ReceiptPaymentMethod;
};
export type LinkCandidate = {
  id: string;
  occurredAt: string; // YYYY-MM-DD
  amountMinor: number;
  note: string | null;
  type: string; // transactions.type
  accountId: string;
  accountName: string;
  accountType: string; // accounts.type
  currency: string; // accounts.currency
  linked: boolean; // ya tiene un ticket enlazado
};
export type ReceiptLinkDecision =
  | { kind: "link"; tx: LinkCandidate }
  | { kind: "pending" }
  | { kind: "review"; candidates: number; shared: boolean }
  | { kind: "cash" };
export type LinkCounts = { link: number; pending: number; review: number; cash: number };

export function isLinkCandidate(r: LinkableReceipt, t: LinkCandidate, bankNoteRe: RegExp): boolean {
  return (
    t.type === "expense" &&
    t.currency === r.currency &&
    RECEIPT_LINK_ACCOUNT_TYPES.includes(t.accountType) &&
    t.amountMinor === r.totalMinor &&
    daysApart(t.occurredAt, r.purchasedOn) <= RECEIPT_MATCH_WINDOW_DAYS &&
    bankNoteRe.test(normalizeDescription(t.note ?? "")) &&
    !t.linked
  );
}

/** Decide el enlace de cada ticket. La clave del resultado es `externalId`. No muta los argumentos. */
export function planReceiptLinks(
  receipts: LinkableReceipt[],
  candidates: LinkCandidate[],
  bankNoteRe: RegExp,
): Map<string, ReceiptLinkDecision> {
  const lists = new Map<string, LinkCandidate[]>();
  const soleOwners = new Map<string, number>();
  for (const r of receipts) {
    if (r.paymentMethod === "cash") continue;
    const list = candidates.filter((t) => isLinkCandidate(r, t, bankNoteRe));
    lists.set(r.externalId, list);
    if (list.length === 1) soleOwners.set(list[0].id, (soleOwners.get(list[0].id) ?? 0) + 1);
  }
  const out = new Map<string, ReceiptLinkDecision>();
  for (const r of receipts) {
    if (r.paymentMethod === "cash") {
      out.set(r.externalId, { kind: "cash" });
      continue;
    }
    const list = lists.get(r.externalId) ?? [];
    if (list.length === 0) {
      out.set(r.externalId, { kind: "pending" });
    } else if (list.length > 1) {
      out.set(r.externalId, { kind: "review", candidates: list.length, shared: false });
    } else if ((soleOwners.get(list[0].id) ?? 0) > 1) {
      out.set(r.externalId, { kind: "review", candidates: 1, shared: true });
    } else {
      out.set(r.externalId, { kind: "link", tx: list[0] });
    }
  }
  return out;
}

export function linkCounts(decisions: Iterable<ReceiptLinkDecision>): LinkCounts {
  const c: LinkCounts = { link: 0, pending: 0, review: 0, cash: 0 };
  for (const d of decisions) c[d.kind]++;
  return c;
}
