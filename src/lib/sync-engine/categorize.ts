// Categorización: historial del usuario → reglas locales → "Por categorizar", y carga de rules.json
// (reglas + bandas fx). Puro.
import { z } from "zod";
import { CATEGORY_NAME_MAX } from "../categories.ts";
import { nameKey } from "../import.ts";
import { buildFxBands, fxConfigSchema } from "./fx.ts";
import type { FxBands } from "./fx.ts";
import { merchantName, normalizeDescription } from "./text.ts";

export const UNCATEGORIZED_CATEGORY_NAME = "Por categorizar";
export const UNCATEGORIZED_CATEGORY_ICON = "circle-ellipsis";

export type EntryKind = "income" | "expense";
export type CategoryRef = { id: string; name: string; kind: EntryKind; archived: boolean };
export type HistoryRow = {
  note: string;
  type: EntryKind;
  categoryId: string;
  count: number;
  lastAt: string;
};
export type SyncRule = { pattern: string; regex: RegExp; category: string; kind?: EntryKind };
export type CategoryDecision =
  | { via: "historial" | "regla"; categoryId: string; name: string }
  | { via: "respaldo"; categoryId: null; name: typeof UNCATEGORIZED_CATEGORY_NAME };

const rulesSchema = z.strictObject({
  rules: z.array(
    z.strictObject({
      pattern: z.string().min(1).max(500),
      category: z.string().trim().min(1).max(CATEGORY_NAME_MAX),
      kind: z.enum(["expense", "income"]).optional(),
    }),
  ),
  fx: fxConfigSchema.optional(),
});

export function parseRules(
  text: string,
): { ok: true; rules: SyncRule[]; fx: FxBands } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return {
      ok: false,
      error: `rules.json inválido: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const parsed = rulesSchema.safeParse(json);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: `rules.json inválido: ${detail}` };
  }
  const rules: SyncRule[] = [];
  for (let i = 0; i < parsed.data.rules.length; i++) {
    const r = parsed.data.rules[i];
    let regex: RegExp;
    try {
      regex = new RegExp(r.pattern, "i");
    } catch (e) {
      return {
        ok: false,
        error: `Regla ${i + 1}: patrón inválido (${e instanceof Error ? e.message : String(e)})`,
      };
    }
    rules.push({ pattern: r.pattern, regex, category: r.category, kind: r.kind });
  }
  return { ok: true, rules, fx: buildFxBands(parsed.data.fx) };
}

export type Categorizer = {
  categorize(type: EntryKind, description: string): CategoryDecision;
  readonly warnings: string[];
};

export function buildCategorizer(input: {
  categories: CategoryRef[];
  history: HistoryRow[];
  rules: SyncRule[];
  /** Clave de comercio (default `merchantName`); solo se cambia para medir contra `merchantKey`. */
  keyOf?: (s: string) => string | null;
}): Categorizer {
  const keyOf = input.keyOf ?? merchantName;
  const fallbackKey = nameKey(UNCATEGORIZED_CATEGORY_NAME);
  const active = input.categories.filter((c) => !c.archived);
  const byId = new Map(active.map((c) => [c.id, c]));

  // "type|clave de comercio" → categoryId → { count, lastAt }
  const index = new Map<string, Map<string, { count: number; lastAt: string }>>();
  for (const row of input.history) {
    const cat = byId.get(row.categoryId);
    if (!cat || nameKey(cat.name) === fallbackKey || cat.kind !== row.type) continue;
    const mk = keyOf(row.note);
    if (!mk) continue;
    const key = `${row.type}|${mk}`;
    let perCategory = index.get(key);
    if (!perCategory) {
      perCategory = new Map();
      index.set(key, perCategory);
    }
    const prev = perCategory.get(row.categoryId);
    if (prev) {
      prev.count += row.count;
      if (row.lastAt > prev.lastAt) prev.lastAt = row.lastAt;
    } else {
      perCategory.set(row.categoryId, { count: row.count, lastAt: row.lastAt });
    }
  }

  const warnings: string[] = [];
  const warned = new Set<string>();

  return {
    warnings,
    categorize(type, description) {
      const mk = keyOf(description);
      const hist = mk ? index.get(`${type}|${mk}`) : undefined;
      if (hist) {
        let best: { id: string; name: string; count: number; lastAt: string } | null = null;
        for (const [id, v] of hist) {
          const name = byId.get(id)?.name ?? "";
          if (
            !best ||
            v.count > best.count ||
            (v.count === best.count && v.lastAt > best.lastAt) ||
            (v.count === best.count && v.lastAt === best.lastAt && name < best.name)
          ) {
            best = { id, name, count: v.count, lastAt: v.lastAt };
          }
        }
        if (best) return { via: "historial", categoryId: best.id, name: best.name };
      }

      const normalized = normalizeDescription(description);
      for (const rule of input.rules) {
        if (rule.kind && rule.kind !== type) continue;
        if (!rule.regex.test(normalized)) continue;
        const target = active.find(
          (c) => c.kind === type && nameKey(c.name) === nameKey(rule.category),
        );
        if (target) return { via: "regla", categoryId: target.id, name: target.name };
        const wk = `${rule.pattern}|${type}`;
        if (!warned.has(wk)) {
          warned.add(wk);
          warnings.push(
            `La regla «${rule.pattern}» apunta a «${rule.category}», que no existe (o está archivada) como categoría de ${type === "expense" ? "gasto" : "ingreso"}; se ignora.`,
          );
        }
      }
      return { via: "respaldo", categoryId: null, name: UNCATEGORIZED_CATEGORY_NAME };
    },
  };
}
