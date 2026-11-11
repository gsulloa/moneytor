// Valida y traduce la respuesta de Codex a ids reales. Puro.
import { REASON_PROMPT_MAX, codexOutputSchema } from "./prompt.ts";
import type { RefMaps } from "./prompt.ts";

export const REASON_DB_MAX = 160;

/** Motivo de Codex: texto plano de una línea, sin caracteres de control, máx. 120. */
export function sanitizeReason(reason: string): string {
  return reason
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REASON_PROMPT_MAX)
    .trim();
}

export type ParsedSuggestion = {
  transactionId: string;
  categoryId: string | null;
  confidence: "high" | "medium" | "low";
  reason: string;
  ownTransfer: boolean;
};
export type ParseResult =
  | { ok: true; suggestions: ParsedSuggestion[]; discarded: number }
  | { ok: false; error: string };

export function parseCodexOutput(raw: string, refs: RefMaps): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "La respuesta de Codex no es JSON válido." };
  }
  const parsed = codexOutputSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: "La respuesta de Codex no tiene el formato esperado." };
  }
  const seen = new Set<string>();
  const suggestions: ParsedSuggestion[] = [];
  let discarded = 0;
  for (const s of parsed.data.suggestions) {
    const item = refs.items.get(s.ref);
    if (!item || seen.has(s.ref)) {
      discarded++;
      continue;
    }
    if (s.ownTransfer && s.categoryRef !== null) {
      discarded++;
      continue;
    }
    let categoryId: string | null = null;
    if (s.categoryRef !== null) {
      const cat = refs.categories.get(s.categoryRef);
      if (!cat || cat.kind !== item.type) {
        discarded++;
        continue;
      }
      categoryId = cat.id;
    }
    seen.add(s.ref);
    suggestions.push({
      transactionId: item.id,
      categoryId,
      confidence: s.confidence,
      reason: sanitizeReason(s.reason),
      ownTransfer: s.ownTransfer,
    });
  }
  return { ok: true, suggestions, discarded };
}
