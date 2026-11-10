// Agrupa los ítems de texto de un PDF en filas de lectura (puro, sin dependencias de PDF).
import type { ReceiptRow, ReceiptTextItem } from "./types.ts";

export const ROW_Y_TOLERANCE = 2;

/** NFC, espacios colapsados, trim. */
export function cleanText(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

/**
 * Agrupa por ancla: el ítem de mayor `y` abre la fila y entran los que estén a
 * `ROW_Y_TOLERANCE` o menos de esa ancla (sin encadenar, para que no haya deriva).
 */
export function groupTextItems(items: ReceiptTextItem[]): ReceiptRow[] {
  const cleaned = items
    .filter((i) => Number.isFinite(i.x) && Number.isFinite(i.y))
    .map((i) => ({ x: i.x, y: i.y, text: cleanText(i.str) }))
    .filter((i) => i.text !== "")
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const groups: { anchorY: number; cells: { x: number; text: string }[] }[] = [];
  for (const item of cleaned) {
    const open = groups[groups.length - 1];
    if (!open || open.anchorY - item.y > ROW_Y_TOLERANCE) {
      groups.push({ anchorY: item.y, cells: [{ x: item.x, text: item.text }] });
    } else {
      open.cells.push({ x: item.x, text: item.text });
    }
  }

  return groups.map((g) => {
    const cells = [...g.cells].sort((a, b) => a.x - b.x);
    return { y: g.anchorY, cells, text: cleanText(cells.map((c) => c.text).join(" ")) };
  });
}
