// Lectura de libros .xls (BIFF8) con SheetJS → matrices por hoja. SheetJS lo inyecta quien llama
// (el navegador lo carga con import() dinámico), así este módulo no lo arrastra al bundle inicial.
import type * as XLSX from "xlsx";
import { BANK_SHEET_MAX_ROWS } from "./bank-formats/index.ts";
import type { ImportSheet } from "./bank-formats/types.ts";
import { cellText } from "./import.ts";
import type { CellValue } from "./import.ts";

export type SheetJs = Pick<typeof XLSX, "read" | "utils">;

function toCell(v: unknown): CellValue {
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return cellText(v);
  return null;
}

export function workbookToSheets(
  xlsx: SheetJs,
  data: ArrayBuffer,
  opts?: { maxSheets?: number; maxRows?: number },
): ImportSheet[] {
  const wb = xlsx.read(new Uint8Array(data), {
    type: "array",
    cellDates: false,
    cellHTML: false,
    cellNF: false,
    sheetRows: (opts?.maxRows ?? BANK_SHEET_MAX_ROWS) + 1,
  });
  const sheets: ImportSheet[] = [];
  for (const name of wb.SheetNames.slice(0, opts?.maxSheets ?? 5)) {
    const ws = wb.Sheets[name];
    const ref = ws?.["!ref"];
    if (!ws || !ref) {
      sheets.push({ name, rows: [] });
      continue;
    }
    // Fuerza el inicio en A1 para que el índice de columna sea absoluto.
    const range = xlsx.utils.decode_range(ref);
    range.s = { r: 0, c: 0 };
    const raw = xlsx.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
      range,
    });
    sheets.push({ name, rows: raw.map((row) => row.map(toCell)) });
  }
  return sheets;
}
