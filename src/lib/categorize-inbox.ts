import { z } from "zod";
import type { Categorizer } from "./sync-engine/categorize.ts";
import { merchantKey } from "./sync-engine/text.ts";
import { decodeCursor, encodeCursor, type EntryType, type TransactionCursor } from "./transactions.ts";

/** Máximo de movimientos por acción de categorizar/deshacer. */
export const CATEGORIZE_MAX_IDS = 200;
export const INBOX_GROUP_LIMIT = 10;
export const INBOX_GROUP_MIN_COUNT = 2;

export const categorizeInputSchema = z.strictObject({
  transactionIds: z
    .array(z.uuid())
    .min(1)
    .max(CATEGORIZE_MAX_IDS)
    .transform((ids) => [...new Set(ids.map((s) => s.toLowerCase()))]),
  categoryId: z.uuid(),
});
export type CategorizeInput = z.infer<typeof categorizeInputSchema>;

export const undoCategorizeInputSchema = z.strictObject({
  categoryId: z.uuid(), // la categoría que se acaba de asignar
  items: z
    .array(
      z.strictObject({
        transactionId: z.uuid(),
        previousCategoryId: z.uuid().nullable(),
      }),
    )
    .min(1)
    .max(CATEGORIZE_MAX_IDS),
});
export type UndoCategorizeInput = z.infer<typeof undoCategorizeInputSchema>;

export type UndoEntry = { transactionId: string; previousCategoryId: string | null };
export type CategorizeActionResult =
  | { ok: true; message: string; categoryId: string; undo: UndoEntry[] }
  | { ok: false; message: string };

export type InboxItem = {
  id: string;
  type: EntryType;
  amountMinor: number;
  currency: string;
  occurredAt: string;
  note: string | null;
  accountName: string;
  suggestionId: string | null;
};
export type PendingGroupRow = { type: EntryType; note: string | null; count: number; ids: string[] };
export type MerchantGroup = {
  key: string;
  type: EntryType;
  label: string;
  count: number;
  ids: string[];
  sampleNote: string;
  suggestionId: string | null;
};

export function countPending(rows: PendingGroupRow[]): number {
  return rows.reduce((acc, r) => acc + r.count, 0);
}

/** Fusiona filas agregadas por (type, note) en grupos por comercio normalizado. */
export function buildMerchantGroups(
  rows: PendingGroupRow[],
  opts: { minCount?: number; limit?: number; maxIds?: number } = {},
): MerchantGroup[] {
  const minCount = opts.minCount ?? INBOX_GROUP_MIN_COUNT;
  const limit = opts.limit ?? INBOX_GROUP_LIMIT;
  const maxIds = opts.maxIds ?? CATEGORIZE_MAX_IDS;
  const map = new Map<string, MerchantGroup & { bestCount: number }>();
  for (const r of rows) {
    if (r.note === null) continue;
    const mk = merchantKey(r.note);
    if (mk === null) continue;
    const key = `${r.type}|${mk}`;
    const g = map.get(key);
    if (g) {
      g.count += r.count;
      g.ids.push(...r.ids);
      if (r.count > g.bestCount) {
        g.bestCount = r.count;
        g.sampleNote = r.note;
      }
    } else {
      map.set(key, {
        key,
        type: r.type,
        label: mk,
        count: r.count,
        ids: [...r.ids],
        sampleNote: r.note,
        suggestionId: null,
        bestCount: r.count,
      });
    }
  }
  return [...map.values()]
    .map((g): MerchantGroup => ({
      key: g.key,
      type: g.type,
      label: g.label,
      count: g.count,
      ids: g.ids.slice(0, maxIds),
      sampleNote: g.sampleNote,
      suggestionId: null,
    }))
    .filter((g) => g.count >= minCount)
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    .slice(0, limit);
}

export function historySuggestion(
  categorizer: Categorizer,
  type: EntryType,
  note: string | null,
): string | null {
  if (!note) return null;
  const d = categorizer.categorize(type, note);
  return d.via === "historial" ? d.categoryId : null;
}

export function buildInboxHref(cursor?: TransactionCursor | null): string {
  const base = "/movimientos/por-categorizar";
  return cursor ? `${base}?cursor=${encodeCursor(cursor)}` : base;
}

export function parseInboxSearchParams(raw: Record<string, string | string[] | undefined>): {
  cursor: TransactionCursor | null;
} {
  const c = Array.isArray(raw.cursor) ? raw.cursor[0] : raw.cursor;
  return { cursor: decodeCursor(c) };
}
