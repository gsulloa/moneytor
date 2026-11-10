// Registro de formatos de banco del importador web.
import { z } from "zod";
import { IMPORT_MAX_ROWS, cellText } from "../import.ts";
import type { BankFormatId } from "../transaction-source.ts";
import { santanderEs } from "./santander-es.ts";
import type { BankFormat, BankFormatDetection, ImportSheet } from "./types.ts";

export type { BankFormat, BankFormatDetection, BankFormatMovement, ImportSheet } from "./types.ts";

export const BANK_FORMATS: Record<BankFormatId, BankFormat> = { "santander-es": santanderEs };
export const BANK_SHEET_MAX_ROWS = IMPORT_MAX_ROWS + 50;
export const BANK_SHEET_MAX_COLS = 20;

export function getBankFormat(id: BankFormatId): BankFormat {
  return BANK_FORMATS[id];
}

/** Primer formato y primera hoja que detecten. */
export function detectBankFormat(
  sheets: ImportSheet[],
): { format: BankFormat; sheet: ImportSheet; detection: BankFormatDetection } | null {
  for (const format of Object.values(BANK_FORMATS)) {
    for (const sheet of sheets) {
      const detection = format.detect(sheet);
      if (detection) return { format, sheet, detection };
    }
  }
  return null;
}

export type BankSheetCell = string | number | boolean | null;
export type BankSheetPayload = { name: string | null; rows: BankSheetCell[][] };

/** Hoja lista para enviar al servidor: columnas acotadas, fechas como texto, sin filas vacías al final. */
export function toBankSheetPayload(sheet: ImportSheet): BankSheetPayload {
  const rows: BankSheetCell[][] = sheet.rows.map((row) =>
    Array.from({ length: Math.min(row.length, BANK_SHEET_MAX_COLS) }, (_, i): BankSheetCell => {
      const v = row[i];
      if (v === undefined || v === null) return null;
      if (v instanceof Date) return cellText(v);
      return v;
    }),
  );
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c === null || c === "")) rows.pop();
  return { name: sheet.name, rows };
}

export const bankCellSchema = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);
export const bankSheetSchema = z.strictObject({
  name: z.string().max(100).nullable(),
  rows: z.array(z.array(bankCellSchema).max(BANK_SHEET_MAX_COLS)).min(1).max(BANK_SHEET_MAX_ROWS),
});
