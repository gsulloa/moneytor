// Sugerencias de categoría por comercio (historial + reglas por defecto). Puro: lo usan cliente y servidor.
import {
  buildCategorizer,
  type Categorizer,
  type CategoryRef,
  type EntryKind,
  type HistoryRow,
} from "./sync-engine/categorize.ts";
import { DEFAULT_SYNC_RULES } from "./sync-engine/default-rules.ts";
import { merchantName } from "./sync-engine/text.ts";
import type { ImportRowPayload, NormalizedRow } from "./import.ts";

export const SUGGESTION_HISTORY_LIMIT = 300;
export type ImportCategorySuggestion = { line: number; category: string };

/**
 * Compacta el historial por (tipo, comercio, categoría): suma `count`, toma el `lastAt` mayor y deja
 * `note = merchantName(note)`. Ordena por frecuencia y recorta a `limit`.
 */
export function compactHistory(
  rows: HistoryRow[],
  limit: number = SUGGESTION_HISTORY_LIMIT,
): HistoryRow[] {
  const map = new Map<string, HistoryRow>();
  for (const r of rows) {
    const name = merchantName(r.note);
    if (name === null) continue;
    const key = `${r.type}|${name}|${r.categoryId}`;
    const prev = map.get(key);
    if (prev) {
      prev.count += r.count;
      if (r.lastAt > prev.lastAt) prev.lastAt = r.lastAt;
    } else {
      map.set(key, { note: name, type: r.type, categoryId: r.categoryId, count: r.count, lastAt: r.lastAt });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...map.values()]
    .sort(
      (a, b) =>
        b.count - a.count ||
        cmp(b.lastAt, a.lastAt) ||
        cmp(a.note, b.note) ||
        cmp(a.categoryId, b.categoryId),
    )
    .slice(0, limit);
}

export function buildSuggestionCategorizer(
  categories: CategoryRef[],
  history: HistoryRow[],
): Categorizer {
  return buildCategorizer({ categories, history, rules: DEFAULT_SYNC_RULES });
}

export function suggestCategoryId(
  categorizer: Categorizer,
  type: EntryKind,
  note: string,
  allowedIds: ReadonlySet<string>,
): string | null {
  if (note.trim() === "") return null;
  const d = categorizer.categorize(type, note);
  return d.categoryId !== null && allowedIds.has(d.categoryId) ? d.categoryId : null;
}

export function suggestImportCategories(
  rows: ImportRowPayload[],
  categorizer: Categorizer,
): ImportCategorySuggestion[] {
  const out: ImportCategorySuggestion[] = [];
  for (const row of rows) {
    if (row.type === "transfer" || row.category !== null) continue;
    if (row.note === null || row.note.trim() === "") continue;
    const d = categorizer.categorize(row.type, row.note);
    if (d.categoryId !== null) out.push({ line: row.line, category: d.name });
  }
  return out;
}

export function applyImportCategorySuggestions(
  rows: ImportRowPayload[],
  suggestions: ImportCategorySuggestion[],
): ImportRowPayload[] {
  const byLine = new Map(suggestions.map((s) => [s.line, s.category]));
  return rows.map((r) => {
    const category = r.category === null ? byLine.get(r.line) : undefined;
    return category === undefined ? r : { ...r, category };
  });
}

export function applyNormalizedCategorySuggestions(
  rows: NormalizedRow[],
  suggestions: ImportCategorySuggestion[],
): NormalizedRow[] {
  const byLine = new Map(suggestions.map((s) => [s.line, s.category]));
  return rows.map((n) => {
    if (n.payload === null || n.payload.category !== null) return n;
    const category = byLine.get(n.line);
    if (category === undefined) return n;
    return {
      ...n,
      payload: { ...n.payload, category },
      display: { ...n.display, category },
      categorySuggested: true,
    };
  });
}
