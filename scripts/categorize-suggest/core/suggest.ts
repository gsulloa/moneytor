// Orquesta una ronda con DB: leer pendientes → generar (una llamada a Codex) → escribir.
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { listCategoryHistory, listUserCategories } from "../../bank-sync/core/repo.ts";
import type { CodexRunner } from "./codex.ts";
import { generateSuggestions } from "./generate.ts";
import { findUserDisplayName, listPendingForSuggestion, writeSuggestions } from "./repo.ts";

export type SuggestRow = {
  occurredAt: string;
  note: string;
  categoryName: string | null;
  confidence: string;
  reason: string;
  ownTransfer: boolean;
};
export type SuggestPendingResult =
  | { status: "empty" }
  | { status: "failed"; error: string; pending: number }
  | {
      status: "ok";
      pending: number;
      proposed: number;
      withoutProposal: number;
      discarded: number;
      written: number | null;
      rows: SuggestRow[];
    };

export async function suggestPending(
  db: ScriptDb,
  userId: string,
  o: {
    limit: number;
    redo: boolean;
    commit: boolean;
    runner: CodexRunner;
    mask?: (s: string) => string;
  },
): Promise<SuggestPendingResult> {
  const [items, categories, history, ownerName] = await Promise.all([
    listPendingForSuggestion(db, userId, { limit: o.limit, redo: o.redo }),
    listUserCategories(db, userId),
    listCategoryHistory(db, userId),
    findUserDisplayName(db, userId),
  ]);
  if (items.length === 0) return { status: "empty" };
  const r = await generateSuggestions(
    { items, categories, history, ownerName, mask: o.mask },
    o.runner,
  );
  if (!r.ok) return { status: "failed", error: r.error, pending: items.length };
  const byId = new Map(items.map((i) => [i.id, i]));
  const nameById = new Map(categories.map((c) => [c.id, c.name]));
  const rows: SuggestRow[] = [];
  for (const s of r.suggestions) {
    const item = byId.get(s.transactionId);
    if (!item) continue;
    rows.push({
      occurredAt: item.occurredAt,
      note: item.note,
      categoryName: s.categoryId ? (nameById.get(s.categoryId) ?? null) : null,
      confidence: s.confidence,
      reason: s.reason,
      ownTransfer: s.ownTransfer,
    });
  }
  const written = o.commit ? await writeSuggestions(db, userId, r.suggestions) : null;
  const proposed = r.suggestions.filter((s) => s.categoryId !== null).length;
  return {
    status: "ok",
    pending: items.length,
    proposed,
    withoutProposal: r.suggestions.length - proposed,
    discarded: r.discarded,
    written,
    rows,
  };
}
