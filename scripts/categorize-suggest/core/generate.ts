// Generación de propuestas sin DB: prompt → Codex (una llamada) → parseo. Nunca lanza.
import type { CategoryRef, HistoryRow } from "../../../src/lib/sync-engine/categorize.ts";
import { CODEX_TIMEOUT_MS, CodexError } from "./codex.ts";
import type { CodexRunner } from "./codex.ts";
import { parseCodexOutput } from "./parse.ts";
import type { ParsedSuggestion } from "./parse.ts";
import { buildPrompt, codexJsonSchema } from "./prompt.ts";
import type { RefMaps, SuggestItem } from "./prompt.ts";

export type GenerateInput = {
  items: SuggestItem[];
  categories: CategoryRef[];
  history: HistoryRow[];
  ownerName: string | null;
  mask?: (s: string) => string;
};
export type GenerateResult =
  | { ok: true; suggestions: ParsedSuggestion[]; discarded: number; sent: number; refs: RefMaps }
  | { ok: false; error: string };

export async function generateSuggestions(
  input: GenerateInput,
  runner: CodexRunner,
  timeoutMs = CODEX_TIMEOUT_MS,
): Promise<GenerateResult> {
  if (input.items.length === 0) {
    return {
      ok: true,
      suggestions: [],
      discarded: 0,
      sent: 0,
      refs: { items: new Map(), categories: new Map() },
    };
  }
  const { prompt, refs, payload } = buildPrompt(input);
  let raw: string;
  try {
    raw = await runner({ prompt, schema: codexJsonSchema(), timeoutMs });
  } catch (e) {
    return {
      ok: false,
      error: e instanceof CodexError ? e.message : "Error inesperado al ejecutar Codex.",
    };
  }
  const parsed = parseCodexOutput(raw, refs);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    suggestions: parsed.suggestions,
    discarded: parsed.discarded,
    sent: payload.items.length,
    refs,
  };
}

