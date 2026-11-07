import {
  IMPORT_MAX_FILE_BYTES,
  decodeCsvBytes,
  parseCsv,
  type CellValue,
} from "@/lib/import";

export type ReadImportFileResult =
  | { ok: true; matrix: CellValue[][] }
  | { ok: false; error: string };

/** File -> matriz de celdas. Solo para componentes cliente; read-excel-file se carga bajo demanda. */
export async function readImportFile(file: File): Promise<ReadImportFileResult> {
  const name = file.name.toLowerCase();
  const isCsv = name.endsWith(".csv");
  const isXlsx = name.endsWith(".xlsx");
  if (!isCsv && !isXlsx) {
    return { ok: false, error: "Formato no soportado. Guarda el archivo como .xlsx o .csv." };
  }
  if (file.size > IMPORT_MAX_FILE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toLocaleString("es-CL", { maximumFractionDigits: 1 });
    return { ok: false, error: `El archivo pesa ${mb} MB; el máximo es 2 MB.` };
  }
  try {
    if (isCsv) {
      return { ok: true, matrix: parseCsv(decodeCsvBytes(new Uint8Array(await file.arrayBuffer()))) };
    }
    const { readSheet } = await import("read-excel-file/universal");
    // Los tipos de la librería declaran un CellValue más ancho que el real.
    const matrix = (await readSheet(await file.arrayBuffer())) as unknown as CellValue[][];
    return { ok: true, matrix };
  } catch {
    return {
      ok: false,
      error: isCsv
        ? "No pudimos leer el archivo."
        : "No pudimos leer el archivo. Verifica que sea un .xlsx válido.",
    };
  }
}
