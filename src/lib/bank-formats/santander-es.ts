// Exportación «Movimientos» (.xls) de Santander España. Puro y síncrono (sin node:crypto).
// No usa posiciones fijas: busca el encabezado y la IBAN. Nunca expone la IBAN completa ni el titular.
import { IMPORT_MAX_ROWS, cellText, parseImportDate } from "../import.ts";
import type { CellValue } from "../import.ts";
import { isCurrencyCode } from "../money.ts";
import { sha1Hex } from "../sha1.ts";
import { normalizeDescription } from "../sync-engine/text.ts";
import { BANK_FORMAT_LABELS } from "../transaction-source.ts";
import { signedAmountToMinor } from "./amount.ts";
import type {
  BankFormat,
  BankFormatDetection,
  BankFormatMovement,
  BankFormatParseResult,
  ImportSheet,
} from "./types.ts";

const IBAN_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;
const HEADER_SCAN_ROWS = 15;
const SHEET_NAME = "MOVIMIENTOS";
const MAX_ERRORS = 5;

function norm(v: CellValue): string {
  return normalizeDescription(cellText(v));
}

function findHeader(
  rows: CellValue[][],
): { row: number; col: number; currency: string } | null {
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let r = 0; r < limit; r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      if (norm(row[c]) !== "FECHA OPERACION") continue;
      if (norm(row[c + 1]) !== "FECHA VALOR") continue;
      if (norm(row[c + 2]) !== "CONCEPTO") continue;
      const m = /^IMPORTE ([A-Z]{3})$/.exec(norm(row[c + 3]));
      if (!m) continue;
      if (norm(row[c + 4]) !== "SALDO") continue;
      return { row: r, col: c, currency: m[1] };
    }
  }
  return null;
}

function findIban(
  rows: CellValue[][],
  headerRow: number,
): { iban: string; row: number; col: number } | null {
  for (let r = 0; r < headerRow; r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const iban = cellText(row[c]).replace(/[\s-]/g, "").toUpperCase();
      if (IBAN_RE.test(iban)) return { iban, row: r, col: c };
    }
  }
  return null;
}

function detect(sheet: ImportSheet): BankFormatDetection | null {
  if (sheet.name !== null && normalizeDescription(sheet.name) !== SHEET_NAME) return null;
  const header = findHeader(sheet.rows);
  if (!header) return null;
  const iban = findIban(sheet.rows, header.row);
  if (!iban) return null;
  const rawAlias = cellText(sheet.rows[0]?.[iban.col]);
  const aliasIsIban = rawAlias.replace(/[\s-]/g, "").toUpperCase() === iban.iban;
  return {
    ibanLast4: iban.iban.slice(-4),
    alias: rawAlias === "" || aliasIsIban ? "Cuenta" : rawAlias,
    currency: header.currency,
    headerRow: header.row,
    firstCol: header.col,
  };
}

function parse(sheet: ImportSheet): BankFormatParseResult {
  const d = detect(sheet);
  if (!d) {
    return {
      ok: false,
      errors: ["El archivo no tiene el formato de la exportación de Santander España."],
    };
  }
  if (!isCurrencyCode(d.currency)) {
    return { ok: false, errors: [`Moneda no soportada: «${d.currency}».`] };
  }
  const currency = d.currency;
  const errors: string[] = [];
  const movements: BankFormatMovement[] = [];
  const seen = new Map<string, number>();

  for (let r = d.headerRow + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r] ?? [];
    const cells = [0, 1, 2, 3, 4].map((i) => row[d.firstCol + i]);
    if (cells.every((c) => cellText(c) === "")) continue;

    const date = parseImportDate(cells[0]);
    if (!date.ok) {
      errors.push(`Fila ${r + 1}: fecha de operación inválida.`);
      continue;
    }
    const signed = signedAmountToMinor(cells[3], currency);
    if (!signed.ok) {
      errors.push(`Fila ${r + 1}: ${signed.error}`);
      continue;
    }
    if (signed.minor === 0) {
      errors.push(`Fila ${r + 1}: importe en cero.`);
      continue;
    }
    let balanceMinor: number | null = null;
    if (typeof cells[4] === "number") {
      const b = signedAmountToMinor(cells[4], currency);
      if (b.ok) balanceMinor = b.minor;
    }
    const description = normalizeDescription(cellText(cells[2]));
    const key = `${date.iso}|${signed.minor}|${description}|${balanceMinor ?? ""}`;
    const idx = seen.get(key) ?? 0;
    seen.set(key, idx + 1);
    movements.push({
      line: r + 1,
      date: date.iso,
      amountMinor: Math.abs(signed.minor),
      direction: signed.minor < 0 ? "out" : "in",
      description,
      balanceMinor,
      externalId: "ses:" + sha1Hex(`${key}|${idx}`).slice(0, 32),
    });
  }

  if (errors.length > 0) {
    const shown = errors.slice(0, MAX_ERRORS);
    if (errors.length > MAX_ERRORS) shown.push(`…y ${errors.length - MAX_ERRORS} errores más.`);
    return { ok: false, errors: shown };
  }
  if (movements.length === 0) return { ok: false, errors: ["La exportación no tiene movimientos."] };
  if (movements.length > IMPORT_MAX_ROWS) {
    return {
      ok: false,
      errors: [
        `La exportación tiene ${movements.length} movimientos; el máximo es 1.000. Exporta un periodo más corto.`,
      ],
    };
  }
  return {
    ok: true,
    account: { ibanLast4: d.ibanLast4, currency, alias: d.alias },
    movements,
  };
}

export const santanderEs: BankFormat = {
  id: "santander-es",
  label: BANK_FORMAT_LABELS["santander-es"],
  providerId: "santander-es",
  detect,
  parse,
  externalRef: (ibanLast4) => `santander-es:cc:${ibanLast4}`,
  accountName: ({ alias, ibanLast4 }) => `Santander ${alias} ··${ibanLast4}`,
};
