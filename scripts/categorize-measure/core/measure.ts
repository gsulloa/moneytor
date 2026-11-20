// Medición leave-one-out de cobertura y precisión del historial (puro, sin DB).
import {
  buildCategorizer,
  UNCATEGORIZED_CATEGORY_NAME,
  type CategoryRef,
  type HistoryRow,
} from "../../../src/lib/sync-engine/categorize.ts";
import { nameKey } from "../../../src/lib/import.ts";

export type MeasureResult = {
  transactions: number;
  merchants: number;
  covered: number;
  correct: number;
  coverage: number;
  precision: number;
};

/**
 * Para cada fila agrupada del historial se le quita una transacción y se pregunta al categorizador
 * (solo historial, sin reglas) qué categoría pondría. Peso = `count` de la fila, porque todas las
 * transacciones de una fila comparten nota y darían la misma predicción.
 * Complejidad O(G²) con G = filas agrupadas: con miles de glosas tarda segundos.
 */
export function measureHistory(input: {
  categories: CategoryRef[];
  history: HistoryRow[];
  keyOf: (s: string) => string | null;
}): MeasureResult {
  const fallbackKey = nameKey(UNCATEGORIZED_CATEGORY_NAME);
  const byId = new Map(input.categories.filter((c) => !c.archived).map((c) => [c.id, c]));
  const history = input.history.filter((r) => {
    const cat = byId.get(r.categoryId);
    return cat !== undefined && nameKey(cat.name) !== fallbackKey && cat.kind === r.type;
  });

  let transactions = 0;
  let covered = 0;
  let correct = 0;
  const merchants = new Set<string>();
  for (let i = 0; i < history.length; i++) {
    const r = history[i];
    const mk = input.keyOf(r.note);
    if (mk !== null) merchants.add(`${r.type}|${mk}`);
    const minus = history
      .map((h, j) => (j === i ? { ...h, count: h.count - 1 } : h))
      .filter((h) => h.count > 0);
    const categorizer = buildCategorizer({
      categories: input.categories,
      history: minus,
      rules: [],
      keyOf: input.keyOf,
    });
    const d = categorizer.categorize(r.type, r.note);
    transactions += r.count;
    if (d.via === "historial") {
      covered += r.count;
      if (d.categoryId === r.categoryId) correct += r.count;
    }
  }
  return {
    transactions,
    merchants: merchants.size,
    covered,
    correct,
    coverage: transactions === 0 ? 0 : covered / transactions,
    precision: covered === 0 ? 0 : correct / covered,
  };
}
