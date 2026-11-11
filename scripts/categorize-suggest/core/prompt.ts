// Prompt, payload mínimo y esquemas de la respuesta de Codex. Puro.
// Lo ÚNICO que sale hacia Codex: categories {ref,name,kind}, examples {note,kind,category} e
// items {ref,kind,note}, con toda glosa saneada. Nada de montos, fechas, cuentas ni UUIDs.
import { z } from "zod";
import { nameKey } from "../../../src/lib/import.ts";
import { UNCATEGORIZED_CATEGORY_NAME } from "../../../src/lib/sync-engine/categorize.ts";
import type {
  CategoryRef,
  EntryKind,
  HistoryRow,
} from "../../../src/lib/sync-engine/categorize.ts";
import { merchantKey } from "../../../src/lib/sync-engine/text.ts";
import { ownerNameVariants, sanitizeNoteForPrompt } from "./sanitize.ts";

// occurredAt es solo para la tabla local; NUNCA se copia al payload.
export type SuggestItem = { id: string; type: EntryKind; note: string; occurredAt: string };

export type PromptPayload = {
  categories: { ref: string; name: string; kind: EntryKind }[];
  examples: { note: string; kind: EntryKind; category: string }[];
  items: { ref: string; kind: EntryKind; note: string }[];
};

export type RefMaps = {
  items: Map<string, { id: string; type: EntryKind }>;
  categories: Map<string, { id: string; kind: EntryKind; name: string }>;
};

export const MAX_EXAMPLES = 150;
export const MAX_ITEMS = 200; // = CATEGORIZE_MAX_IDS
export const REASON_PROMPT_MAX = 120;

export const codexSuggestionSchema = z.strictObject({
  ref: z.string(),
  categoryRef: z.string().nullable(),
  confidence: z.enum(["high", "medium", "low"]),
  ownTransfer: z.boolean(),
  reason: z.string(),
});
export const codexOutputSchema = z.strictObject({
  suggestions: z.array(codexSuggestionSchema),
});

export function codexJsonSchema(): Record<string, unknown> {
  const { $schema: _omit, ...rest } = z.toJSONSchema(codexOutputSchema) as Record<string, unknown>;
  void _omit;
  return rest;
}

const isUncategorized = (name: string) => nameKey(name) === nameKey(UNCATEGORIZED_CATEGORY_NAME);

export function selectExamples(
  history: HistoryRow[],
  categories: CategoryRef[],
  max = MAX_EXAMPLES,
): { note: string; kind: EntryKind; categoryId: string }[] {
  const valid = new Map(
    categories.filter((c) => !c.archived && !isUncategorized(c.name)).map((c) => [c.id, c]),
  );
  type Group = { total: number; last: string; rep: HistoryRow; key: string };
  const groups = new Map<string, Group>();
  for (const row of history) {
    const cat = valid.get(row.categoryId);
    if (!cat || cat.kind !== row.type) continue;
    const mk = merchantKey(row.note);
    if (mk === null) continue;
    const key = `${row.type}|${mk}`;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { total: row.count, last: row.lastAt, rep: row, key });
      continue;
    }
    g.total += row.count;
    if (row.lastAt > g.last) g.last = row.lastAt;
    const r = g.rep;
    if (
      row.count > r.count ||
      (row.count === r.count &&
        (row.lastAt > r.lastAt || (row.lastAt === r.lastAt && row.note < r.note)))
    ) {
      g.rep = row;
    }
  }
  return [...groups.values()]
    .sort((a, b) =>
      b.total !== a.total
        ? b.total - a.total
        : a.last !== b.last
          ? a.last < b.last
            ? 1
            : -1
          : a.key < b.key
            ? -1
            : a.key > b.key
              ? 1
              : 0,
    )
    .slice(0, max)
    .map((g) => ({ note: g.rep.note, kind: g.rep.type, categoryId: g.rep.categoryId }));
}

export type BuildPromptInput = {
  items: SuggestItem[];
  categories: CategoryRef[];
  history: HistoryRow[];
  ownerName: string | null;
  mask?: (s: string) => string;
};

const INSTRUCTIONS = [
  "Eres un asistente que propone categorías para movimientos bancarios personales. No ejecutes comandos ni leas archivos: responde solo con el JSON pedido.",
  "Para cada ítem de `items`, devuelve una sugerencia con su `ref`.",
  "`categoryRef` debe ser el `ref` de una categoría de `categories` con el mismo `kind` que el ítem, o `null` si no hay base suficiente. Prefiere `null` antes que inventar.",
  "Usa `examples` como referencia de cómo el usuario categorizó glosas parecidas.",
  "Si la glosa parece un traspaso entre cuentas propias (por ejemplo `TRASPASO A [titular]`, el pago de una tarjeta propia o un envío puente de Wise), usa `ownTransfer: true` y `categoryRef: null`.",
  "`confidence`: `high` solo si la glosa coincide claramente con un ejemplo o con un comercio inequívoco; `medium` si es probable; `low` si es una suposición.",
  `\`reason\`: motivo breve en español, máximo ${REASON_PROMPT_MAX} caracteres.`,
  "`[titular]` es el dueño de las cuentas; `[persona]` es un tercero. Nunca intentes reconstruir datos enmascarados.",
];

export function buildPrompt(input: BuildPromptInput): {
  prompt: string;
  payload: PromptPayload;
  refs: RefMaps;
} {
  const variants = ownerNameVariants(input.ownerName);
  const mask = input.mask ?? ((s: string) => s);
  const clean = (s: string) => mask(sanitizeNoteForPrompt(s, variants));

  const active = input.categories
    .filter((c) => !c.archived && !isUncategorized(c.name))
    .sort((a, b) =>
      a.kind !== b.kind ? (a.kind < b.kind ? -1 : 1) : a.name.localeCompare(b.name, "es"),
    );
  const refs: RefMaps = { items: new Map(), categories: new Map() };
  const refOfCategory = new Map<string, string>();
  const categories: PromptPayload["categories"] = [];
  active.forEach((c, i) => {
    const ref = `c${i + 1}`;
    refs.categories.set(ref, { id: c.id, kind: c.kind, name: c.name });
    refOfCategory.set(c.id, ref);
    categories.push({ ref, name: c.name, kind: c.kind });
  });

  const examples: PromptPayload["examples"] = [];
  for (const ex of selectExamples(input.history, input.categories)) {
    const category = refOfCategory.get(ex.categoryId);
    if (!category) continue;
    examples.push({ note: clean(ex.note), kind: ex.kind, category });
  }

  const items: PromptPayload["items"] = [];
  input.items.slice(0, MAX_ITEMS).forEach((it, i) => {
    const ref = `t${i + 1}`;
    refs.items.set(ref, { id: it.id, type: it.type });
    items.push({ ref, kind: it.type, note: clean(it.note) });
  });

  const payload: PromptPayload = { categories, examples, items };
  const prompt = `${INSTRUCTIONS.join("\n")}\n\n${JSON.stringify(payload)}\n`;
  return { prompt, payload, refs };
}
