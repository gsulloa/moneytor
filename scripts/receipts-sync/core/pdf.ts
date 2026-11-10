// PDF en memoria a filas de lectura. `pagesToRows` es pura; `pdfToRows` usa unpdf (sin disco).
import { extractTextItems } from "unpdf";
import { groupTextItems } from "../../../src/lib/receipt-formats/index.ts";
import type { ReceiptRow, ReceiptTextItem } from "../../../src/lib/receipt-formats/index.ts";

/** Agrupa cada página por separado y concatena las filas en orden de página. */
export function pagesToRows(pages: ReceiptTextItem[][]): ReceiptRow[] {
  return pages.flatMap((items) => groupTextItems(items));
}

export async function pdfToRows(bytes: Uint8Array): Promise<ReceiptRow[]> {
  // pdf.js puede transferir el buffer: se le pasa una copia.
  const { items } = await extractTextItems(new Uint8Array(bytes));
  return pagesToRows(
    items.map((page) => page.map((i) => ({ str: i.str, x: i.x, y: i.y }))),
  );
}
