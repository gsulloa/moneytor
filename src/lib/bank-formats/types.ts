// Formatos de banco para el importador web (puro: lo corren navegador, servidor y node --test).
import type { CellValue } from "../import.ts";
import type { CurrencyCode } from "../money.ts";
import type { BankFormatId, BankSyncProviderId } from "../transaction-source.ts";

export type ImportSheet = { name: string | null; rows: CellValue[][] };

export type BankFormatDetection = {
  ibanLast4: string;
  alias: string;
  currency: string;
  headerRow: number;
  firstCol: number;
};

export type BankFormatMovement = {
  line: number; // fila 1-based de la hoja
  date: string; // YYYY-MM-DD (fecha de operación)
  amountMinor: number; // > 0, unidades menores
  direction: "in" | "out"; // signo del importe
  description: string; // concepto normalizado (normalizeDescription)
  balanceMinor: number | null; // saldo posterior con signo; null si la celda no es número
  externalId: string; // "ses:" + 32 hex
};

export type BankFormatParseResult =
  | {
      ok: true;
      account: { ibanLast4: string; currency: CurrencyCode; alias: string };
      movements: BankFormatMovement[];
    }
  | { ok: false; errors: string[] }; // máx. 5 mensajes en español

export type BankFormat = {
  id: BankFormatId;
  label: string; // BANK_FORMAT_LABELS[id]
  providerId: BankSyncProviderId; // account_links.provider y paso 4b del motor
  detect(sheet: ImportSheet): BankFormatDetection | null;
  parse(sheet: ImportSheet): BankFormatParseResult;
  externalRef(ibanLast4: string): string;
  accountName(d: { alias: string; ibanLast4: string }): string;
};
