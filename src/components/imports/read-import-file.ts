import type { ImportSheet } from "@/lib/bank-formats/types";
import {
  IMPORT_MAX_FILE_BYTES,
  decodeCsvBytes,
  parseCsv,
  type CellValue,
} from "@/lib/import";
import { workbookToSheets } from "@/lib/spreadsheet";

export type ReadImportFileResult =
  | { ok: true; sheets: ImportSheet[] }
  | { ok: false; error: string };

/**
 * File -> hojas con sus matrices. Solo para componentes cliente; read-excel-file (.xlsx) y SheetJS (.xls)
 * se cargan bajo demanda.
 */
export async function readImportFile(file: File): Promise<ReadImportFileResult> {
  const name = file.name.toLowerCase();
  const isCsv = name.endsWith(".csv");
  const isXlsx = name.endsWith(".xlsx");
  const isXls = name.endsWith(".xls");
  if (!isCsv && !isXlsx && !isXls) {
    return { ok: false, error: "Formato no soportado. Usa .xlsx, .xls o .csv." };
  }
  if (file.size > IMPORT_MAX_FILE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toLocaleString("es-CL", { maximumFractionDigits: 1 });
    return { ok: false, error: `El archivo pesa ${mb} MB; el máximo es 2 MB.` };
  }
  try {
    if (isCsv) {
      const rows = parseCsv(decodeCsvBytes(new Uint8Array(await file.arrayBuffer())));
      return { ok: true, sheets: [{ name: null, rows }] };
    }
    if (isXls) {
      const xlsx = await import("./sheetjs");
      return { ok: true, sheets: workbookToSheets(xlsx, await file.arrayBuffer()) };
    }
    const { readSheet } = await import("read-excel-file/universal");
    // Los tipos de la librería declaran un CellValue más ancho que el real.
    const rows = (await readSheet(await file.arrayBuffer())) as unknown as CellValue[][];
    return { ok: true, sheets: [{ name: null, rows }] };
  } catch {
    return {
      ok: false,
      error: isCsv
        ? "No pudimos leer el archivo."
        : isXls
          ? "No pudimos leer el archivo. Verifica que sea un .xls válido."
          : "No pudimos leer el archivo. Verifica que sea un .xlsx válido.",
    };
  }
}
