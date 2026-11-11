// Enganche de bank-sync: pide propuestas para lo que cayó en «Por categorizar». NUNCA lanza:
// un fallo de Codex deja un AVISO y no cambia la importación ni el código de salida.
import type { CategoryRef, HistoryRow } from "../../../src/lib/sync-engine/categorize.ts";
import type { SyncPlan } from "../../../src/lib/sync-engine/engine.ts";
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { CodexError } from "./codex.ts";
import type { CodexRunner, Env } from "./codex.ts";
import { MAX_ITEMS } from "./prompt.ts";
import type { SuggestItem } from "./prompt.ts";
import { renderSuggestionSummary, renderSuggestionTable } from "./render.ts";
import type { SuggestRowView } from "./render.ts";
import { generateSuggestions } from "./generate.ts";
import type { suggestPending } from "./suggest.ts";

export type PostSyncInput = {
  db: ScriptDb;
  userId: string;
  commit: boolean;
  noSuggest: boolean;
  env: Env;
  plan: SyncPlan;
  categories: CategoryRef[];
  history: HistoryRow[];
  out: (text: string) => void;
  mask: (s: string) => string;
};
export type PostSyncDeps = {
  runner: CodexRunner;
  suggestPending: typeof suggestPending;
  findOwnerName: (db: ScriptDb, userId: string) => Promise<string | null>;
};

const WARN = "AVISO: No se generaron propuestas:";

export async function runPostSyncSuggestions(
  input: PostSyncInput,
  deps?: Partial<PostSyncDeps>,
): Promise<void> {
  const { out, mask } = input;
  const respaldo = input.plan.creates.filter((c) => c.category.via === "respaldo");
  if (input.noSuggest) {
    out("Propuestas de categoría desactivadas.");
    return;
  }
  if (input.env.MONEYTOR_SUGGEST === "0" || respaldo.length === 0) return;
  try {
    // Imports dinámicos: los defaults tocan la DB/Codex y los tests inyectan los suyos.
    const runner = deps?.runner ?? (await import("./codex.ts")).createCodexRunner(input.env);
    if (input.commit) {
      const suggest = deps?.suggestPending ?? (await import("./suggest.ts")).suggestPending;
      const r = await suggest(input.db, input.userId, {
        limit: MAX_ITEMS,
        redo: false,
        commit: true,
        runner,
        mask,
      });
      if (r.status === "failed") out(`${WARN} ${r.error}`);
      else if (r.status === "ok") out(renderSuggestionSummary(r, { committed: true }));
      return;
    }
    const findOwnerName =
      deps?.findOwnerName ?? (await import("./repo.ts")).findUserDisplayName;
    const items: SuggestItem[] = [];
    respaldo.forEach((c, index) => {
      if (c.note === null || c.note.trim() === "") return;
      items.push({ id: `plan-${index}`, type: c.type, note: c.note, occurredAt: c.occurredAt });
    });
    if (items.length === 0) return;
    const ownerName = await findOwnerName(input.db, input.userId);
    const r = await generateSuggestions(
      { items, categories: input.categories, history: input.history, ownerName, mask },
      runner,
    );
    if (!r.ok) {
      out(`${WARN} ${r.error}`);
      return;
    }
    const byId = new Map(items.map((i) => [i.id, i]));
    const nameById = new Map(input.categories.map((c) => [c.id, c.name]));
    const rows: SuggestRowView[] = [];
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
    const proposed = r.suggestions.filter((s) => s.categoryId !== null).length;
    out(renderSuggestionTable(rows, mask));
    out(
      renderSuggestionSummary(
        { proposed, withoutProposal: r.suggestions.length - proposed, discarded: r.discarded },
        { committed: false },
      ),
    );
  } catch (e) {
    out(`${WARN} ${e instanceof CodexError ? e.message : "error inesperado"}`);
  }
}
