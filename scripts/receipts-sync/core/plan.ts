// Decide la acción por ticket (create / skip / review) y cuenta. Puro.
import type { ParsedReceipt } from "../../../src/lib/receipt-formats/index.ts";

export type ReceiptOutcome =
  | { kind: "parsed"; sourceId: string; receivedAt: string; receipt: ParsedReceipt }
  | { kind: "failed"; sourceId: string; receivedAt: string; errors: string[] };
export type ReceiptAction = "create" | "skip:existing" | "skip:duplicado" | "review";
export type PlanRow = {
  action: ReceiptAction;
  externalId: string | null; // null en review
  date: string; // ISO
  storeCode: string | null;
  totalMinor: number | null;
  currency: string | null;
  lines: number | null;
  detail: string;
};
export type PlanCounts = { create: number; existing: number; duplicate: number; review: number };

export function externalIdsToCheck(outcomes: ReceiptOutcome[]): string[] {
  const ids = new Set<string>();
  for (const o of outcomes) if (o.kind === "parsed") ids.add(o.receipt.externalId);
  return [...ids];
}

export function planReceipts(
  outcomes: ReceiptOutcome[],
  existing: ReadonlySet<string>,
  madridDate: (iso: string) => string,
): { rows: PlanRow[]; counts: PlanCounts } {
  const seen = new Set<string>();
  const counts: PlanCounts = { create: 0, existing: 0, duplicate: 0, review: 0 };
  const rows: PlanRow[] = [];
  for (const o of outcomes) {
    if (o.kind === "failed") {
      counts.review++;
      rows.push({
        action: "review",
        externalId: null,
        date: madridDate(o.receivedAt),
        storeCode: null,
        totalMinor: null,
        currency: null,
        lines: null,
        detail: o.errors.join("; "),
      });
      continue;
    }
    const r = o.receipt;
    let action: ReceiptAction;
    if (seen.has(r.externalId)) {
      action = "skip:duplicado";
      counts.duplicate++;
    } else if (existing.has(r.externalId)) {
      action = "skip:existing";
      counts.existing++;
    } else {
      action = "create";
      counts.create++;
    }
    seen.add(r.externalId);
    rows.push({
      action,
      externalId: r.externalId,
      date: r.purchasedOn,
      storeCode: r.storeCode,
      totalMinor: r.totalMinor,
      currency: r.currency,
      lines: r.items.length,
      detail: "",
    });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); // Array.sort es estable
  return { rows, counts };
}

/** Primera aparición de cada ticket parseado que no existe aún (misma regla que `create` en planReceipts). */
export function receiptsToCreate(
  outcomes: ReceiptOutcome[],
  existing: ReadonlySet<string>,
): ParsedReceipt[] {
  const seen = new Set<string>();
  const out: ParsedReceipt[] = [];
  for (const o of outcomes) {
    if (o.kind !== "parsed") continue;
    const id = o.receipt.externalId;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!existing.has(id)) out.push(o.receipt);
  }
  return out;
}
