import { z } from "zod";
import type { Categorizer } from "./sync-engine/categorize.ts";
import { merchantName } from "./sync-engine/text.ts";
import { decodeCursor, encodeCursor, type EntryType, type TransactionCursor } from "./transactions.ts";

/** Máximo de movimientos por acción de categorizar/deshacer. */
export const CATEGORIZE_MAX_IDS = 200;
export const INBOX_GROUP_LIMIT = 10;
export const INBOX_GROUP_MIN_COUNT = 2;

const transactionIdsSchema = z
  .array(z.uuid())
  .min(1)
  .max(CATEGORIZE_MAX_IDS)
  .transform((ids) => [...new Set(ids.map((s) => s.toLowerCase()))]);

export const categorizeInputSchema = z.strictObject({
  transactionIds: transactionIdsSchema,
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

// «Aceptar todas»: la categoría sale de la propia fila en la base, nunca del cliente.
export const acceptSuggestionsInputSchema = z.strictObject({ transactionIds: transactionIdsSchema });
export type AcceptSuggestionsActionResult =
  | { ok: true; message: string; groups: { categoryId: string; undo: UndoEntry[] }[] }
  | { ok: false; message: string };

export const SUGGESTION_CONFIDENCES = ["high", "medium", "low"] as const;
export type SuggestionConfidence = (typeof SUGGESTION_CONFIDENCES)[number];
export const CONFIDENCE_LABELS: Record<SuggestionConfidence, string> = {
  high: "Alta",
  medium: "Media",
  low: "Baja",
};
export type AiSuggestion = {
  categoryId: string | null;
  confidence: SuggestionConfidence;
  reason: string | null;
  ownTransfer: boolean;
};
export type RawSuggestion = {
  suggestedCategoryId: string | null;
  suggestionConfidence: string | null;
  suggestionReason: string | null;
  suggestionFlag: string | null;
};

/** null si no hay propuesta mostrable. `validCategories`: activas, sin «Por categorizar», del usuario. */
export function toAiSuggestion(
  raw: RawSuggestion,
  type: EntryType,
  validCategories: ReadonlyMap<string, EntryType>,
): AiSuggestion | null {
  const confidence = SUGGESTION_CONFIDENCES.find((c) => c === raw.suggestionConfidence);
  if (!confidence) return null;
  if (raw.suggestionFlag === "own_transfer") {
    return { categoryId: null, confidence, reason: raw.suggestionReason, ownTransfer: true };
  }
  if (raw.suggestedCategoryId && validCategories.get(raw.suggestedCategoryId) === type) {
    return {
      categoryId: raw.suggestedCategoryId,
      confidence,
      reason: raw.suggestionReason,
      ownTransfer: false,
    };
  }
  return null;
}

export type InboxItem = {
  id: string;
  type: EntryType;
  amountMinor: number;
  currency: string;
  occurredAt: string;
  note: string | null;
  accountName: string;
  suggestionId: string | null;
  aiSuggestion: AiSuggestion | null;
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

/** Fusiona filas agregadas por (type, note) en grupos por comercio (`merchantName`). */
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
    const mk = merchantName(r.note);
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
