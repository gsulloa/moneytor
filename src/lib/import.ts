// Importación desde Excel/CSV: lógica pura (sin server-only, sin db). La corren el navegador
// (vista previa) y el servidor (validación definitiva), y `node --test`; por eso los imports de
// valores entre módulos de src/lib llevan extensión `.ts`.
import { z } from "zod";
import { CATEGORY_NAME_MAX, type CategoryKindValue } from "./categories.ts";
import {
  CURRENCY_CODES,
  currencyExponent,
  formatMoney,
  parseMoneyInput,
  type CurrencyCode,
} from "./money.ts";
import { TRANSACTION_NOTE_MAX, isValidIsoDate, isoDateSchema } from "./transactions.ts";

/* ---------------------------------- Constantes y tipos --------------------------------- */

export const IMPORT_MAX_ROWS = 1000;
export const IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024;
// Next limita el body de las Server Actions a 1 MB; se deja margen.
export const IMPORT_MAX_REQUEST_BYTES = 900_000;
export const IMPORT_RECENT_LIMIT = 10;
export const IMPORT_FILE_NAME_MAX = 255;
export const IMPORT_ACCEPT = ".xlsx,.xls,.csv";
export const IMPORT_TOO_BIG_MESSAGE =
  "El archivo tiene demasiado texto para importarlo de una vez. Divídelo en partes más pequeñas.";

/** Prefijo de `imports.file_name` de las corridas de `receipts-sync` (cuentan tickets, no movimientos). */
export const RECEIPTS_SYNC_IMPORT_PREFIX = "receipts-sync:";

export function isReceiptsImport(fileName: string): boolean {
  return fileName.startsWith(RECEIPTS_SYNC_IMPORT_PREFIX);
}

/** "1 ticket" / "N tickets" para importaciones de tickets; "1 movimiento" / "N movimientos" si no. */
export function importRowCountLabel(fileName: string, rowCount: number): string {
  const [one, many] = isReceiptsImport(fileName) ? ["ticket", "tickets"] : ["movimiento", "movimientos"];
  return rowCount === 1 ? `1 ${one}` : `${rowCount} ${many}`;
}

/** true si el cuerpo de la petición supera el límite de Server Actions (con margen). */
export function isImportRequestTooBig(req: unknown): boolean {
  return new Blob([JSON.stringify(req)]).size > IMPORT_MAX_REQUEST_BYTES;
}

/** Nombre de archivo sin ruta, acotado; "importacion" si queda vacío. */
export function importFileBaseName(name: string): string {
  const cut = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1).trim();
  return (cut === "" ? "importacion" : cut).slice(0, IMPORT_FILE_NAME_MAX);
}

export type ImportField =
  | "date"
  | "type"
  | "account"
  | "toAccount"
  | "category"
  | "amount"
  | "amountIn"
  | "currency"
  | "note";

export const IMPORT_HEADERS: Record<ImportField, string> = {
  date: "Fecha",
  type: "Tipo",
  account: "Cuenta",
  toAccount: "Cuenta destino",
  category: "Categoría",
  amount: "Monto",
  amountIn: "Monto destino",
  currency: "Moneda",
  note: "Nota",
};
export const IMPORT_FIELDS_ORDER: ImportField[] = [
  "date",
  "type",
  "account",
  "toAccount",
  "category",
  "amount",
  "amountIn",
  "currency",
  "note",
];
export const REQUIRED_HEADER_FIELDS: ImportField[] = ["date", "type", "account", "amount"];

/** Encabezados alternativos aceptados para la columna «Nota» (pasan por normalizeLabel). */
export const NOTE_HEADER_ALIASES: readonly string[] = [
  "Notas",
  "Descripción",
  "Glosa",
  "Detalle",
  "Comentario",
  "Comentarios",
  "Observación",
  "Observaciones",
];

export type ImportType = "income" | "expense" | "transfer";
export const IMPORT_TYPE_LABELS: Record<ImportType, string> = {
  income: "Ingreso",
  expense: "Gasto",
  transfer: "Transferencia",
};

export type CellValue = string | number | boolean | Date | null | undefined;
export type ImportAccountRef = {
  id: string;
  name: string;
  currency: CurrencyCode;
  archived: boolean;
};
export type ImportCategoryRef = {
  id: string;
  name: string;
  kind: CategoryKindValue;
  archived: boolean;
};
export type ImportOptions = { createMissingCategories: boolean; skipDuplicates: boolean };
export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  createMissingCategories: false,
  skipDuplicates: true,
};

export type ImportRowIssue = { line: number; messages: string[] };
export type FindDuplicatesResult =
  | { ok: true; duplicateLines: number[]; suggestedCategories: { line: number; category: string }[] }
  | { ok: false; message: string };
export type ConfirmImportResult =
  | {
      ok: true;
      message: string;
      imported: number;
      skippedDuplicates: number;
      createdCategories: number;
    }
  | { ok: false; message: string; rowErrors?: ImportRowIssue[] };

/* ------------------------------- Encabezados y matriz ---------------------------------- */

export function normalizeLabel(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const HEADER_ALIASES: Record<string, ImportField> = Object.fromEntries([
  ...IMPORT_FIELDS_ORDER.map((f) => [normalizeLabel(IMPORT_HEADERS[f]), f] as const),
  ...NOTE_HEADER_ALIASES.map((a) => [normalizeLabel(a), "note"] as const),
]);

const CANONICAL_LABELS = new Set(
  IMPORT_FIELDS_ORDER.map((f) => normalizeLabel(IMPORT_HEADERS[f])),
);

function pad(n: number, len: number): string {
  return String(n).padStart(len, "0");
}

function dateToIso(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

export function cellText(v: CellValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.trim();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : dateToIso(v);
  return String(v);
}

export function isEmptyRow(row: CellValue[]): boolean {
  return row.every((c) => cellText(c) === "");
}

export type RawImportRow = { line: number; cells: Partial<Record<ImportField, CellValue>> };
export type ParsedImportFile = {
  fileErrors: string[];
  ignoredColumns: string[];
  rows: RawImportRow[];
};

export function parseImportMatrix(matrix: CellValue[][]): ParsedImportFile {
  const out: ParsedImportFile = { fileErrors: [], ignoredColumns: [], rows: [] };
  if (matrix.length === 0) {
    out.fileErrors.push("El archivo está vacío.");
    return out;
  }
  const header = matrix[0];
  const chosen = new Map<ImportField, { idx: number; label: string; text: string }>();
  const seenLabels = new Set<string>();
  const ignored: { idx: number; text: string }[] = [];
  header.forEach((cell, idx) => {
    const text = cellText(cell);
    if (text === "") return;
    const label = normalizeLabel(text);
    const field = HEADER_ALIASES[label];
    if (!field) {
      ignored.push({ idx, text });
      return;
    }
    if (seenLabels.has(label)) {
      out.fileErrors.push(`La columna «${text}» está repetida.`);
      return;
    }
    seenLabels.add(label);
    const prev = chosen.get(field);
    if (!prev) {
      chosen.set(field, { idx, label, text });
    } else if (CANONICAL_LABELS.has(label)) {
      ignored.push({ idx: prev.idx, text: prev.text });
      chosen.set(field, { idx, label, text });
    } else {
      ignored.push({ idx, text });
    }
  });
  out.ignoredColumns = ignored.sort((x, y) => x.idx - y.idx).map((x) => x.text);
  const columnOf = new Map<number, ImportField>();
  const mapped = new Set<ImportField>();
  for (const [field, c] of chosen) {
    columnOf.set(c.idx, field);
    mapped.add(field);
  }
  for (const f of REQUIRED_HEADER_FIELDS) {
    if (!mapped.has(f)) out.fileErrors.push(`Falta la columna «${IMPORT_HEADERS[f]}».`);
  }

  const rows: RawImportRow[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    if (isEmptyRow(row)) continue;
    const cells: RawImportRow["cells"] = {};
    for (const [idx, field] of columnOf) cells[field] = row[idx];
    rows.push({ line: i + 1, cells });
  }
  if (rows.length > IMPORT_MAX_ROWS) {
    out.fileErrors.push(
      `El archivo tiene ${rows.length.toLocaleString("es-CL")} filas con datos; el máximo es 1.000.`,
    );
    return out;
  }
  if (rows.length === 0 && out.fileErrors.length === 0) {
    out.fileErrors.push("El archivo no tiene filas con datos.");
  }
  out.rows = rows;
  return out;
}

/* ------------------------------------------ CSV ---------------------------------------- */

export function decodeCsvBytes(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function detectCsvDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "\n" || ch === "\r") break;
      if (ch === ",") commas++;
      else if (ch === ";") semis++;
    }
  }
  return semis > commas ? ";" : ",";
}

export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "" && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      fieldStarted = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (field !== "" || fieldStarted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/* ---------------------------------- Fechas, tipos, montos ------------------------------- */

export function excelSerialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  return dateToIso(new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000));
}

export type DateParseResult = { ok: true; iso: string } | { ok: false; error: string };

export function parseImportDate(v: CellValue): DateParseResult {
  const raw = cellText(v);
  if (raw === "") return { ok: false, error: "Falta la fecha." };
  const invalid = (): DateParseResult => ({
    ok: false,
    error: `Fecha inválida: «${raw}». Usa dd-mm-aaaa, dd/mm/aaaa o aaaa-mm-dd.`,
  });
  let iso: string | null = null;
  if (v instanceof Date) {
    iso = Number.isNaN(v.getTime()) ? null : dateToIso(v);
  } else if (typeof v === "number") {
    iso = excelSerialToIso(v);
  } else if (typeof v === "string") {
    const s = v.trim();
    const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
    const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (dmy) iso = `${dmy[3]}-${pad(Number(dmy[2]), 2)}-${pad(Number(dmy[1]), 2)}`;
    else if (ymd) iso = `${ymd[1]}-${pad(Number(ymd[2]), 2)}-${pad(Number(ymd[3]), 2)}`;
  }
  if (iso === null || !isValidIsoDate(iso)) return invalid();
  return { ok: true, iso };
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return dateToIso(new Date(Date.UTC(y, m - 1, d + days)));
}

/** Fecha posterior a mañana (en la zona de la app). */
export function isTooFarInFuture(iso: string, today: string): boolean {
  return iso > addDaysIso(today, 1);
}

export function formatIsoDmy(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

export function parseImportType(v: CellValue): ImportType | null {
  switch (normalizeLabel(cellText(v))) {
    case "ingreso":
    case "i":
      return "income";
    case "gasto":
    case "g":
      return "expense";
    case "transferencia":
    case "t":
      return "transfer";
    default:
      return null;
  }
}

export type MinorResult = { ok: true; minor: number } | { ok: false; error: string };

/** Celdas numéricas: respeta los decimales de la moneda (no pasan por parseMoneyInput). */
export function numberToMinor(n: number, currency: CurrencyCode): MinorResult {
  if (!Number.isFinite(n)) return { ok: false, error: "Monto inválido." };
  if (n < 0) return { ok: false, error: "El monto no puede ser negativo." };
  const s = String(Number(n.toFixed(10)));
  if (s.includes("e")) return { ok: false, error: "Monto inválido." };
  const [int, frac = ""] = s.split(".");
  const exp = currencyExponent(currency);
  if (frac.length > exp) {
    return {
      ok: false,
      error: exp === 0 ? `${currency} no admite decimales.` : `${currency} admite hasta ${exp} decimales.`,
    };
  }
  const abs = BigInt(int + frac.padEnd(exp, "0"));
  if (abs > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: "Monto demasiado grande." };
  return { ok: true, minor: Number(abs) };
}

export function cellToMinor(v: CellValue, currency: CurrencyCode): MinorResult {
  let r: MinorResult;
  if (typeof v === "number") r = numberToMinor(v, currency);
  else if (typeof v === "string") r = parseMoneyInput(v, currency);
  else if (v === null || v === undefined) r = { ok: false, error: "Ingresa un monto." };
  else r = { ok: false, error: "Monto inválido." };
  if (r.ok && r.minor === 0) return { ok: false, error: "El monto debe ser mayor a 0." };
  return r;
}

/* ------------------------------ Payload (cliente -> servidor) --------------------------- */

const nameSchema = z.string().trim().min(1).max(100);
const minorSchema = z.int().positive().max(Number.MAX_SAFE_INTEGER);

export const importRowSchema = z.strictObject({
  line: z.int().min(2).max(1_000_000),
  date: isoDateSchema,
  type: z.enum(["income", "expense", "transfer"]),
  account: nameSchema,
  toAccount: nameSchema.nullable(),
  category: nameSchema.nullable(),
  amountMinor: minorSchema,
  amountInMinor: minorSchema.nullable(),
  currency: z.enum(CURRENCY_CODES), // moneda de `account` con la que el cliente calculó amountMinor
  toCurrency: z.enum(CURRENCY_CODES).nullable(),
  note: z.string().trim().max(TRANSACTION_NOTE_MAX).nullable(),
});
export type ImportRowPayload = z.infer<typeof importRowSchema>;

const rowsSchema = z
  .array(importRowSchema)
  .min(1)
  .max(IMPORT_MAX_ROWS)
  .refine((rows) => new Set(rows.map((r) => r.line)).size === rows.length, {
    error: "Filas repetidas.",
  });
export const importDuplicatesRequestSchema = z.strictObject({ rows: rowsSchema });
export const confirmImportRequestSchema = z.strictObject({
  fileName: z.string().trim().min(1).max(IMPORT_FILE_NAME_MAX),
  createMissingCategories: z.boolean(),
  skipDuplicates: z.boolean(),
  rows: rowsSchema,
});
export type ConfirmImportRequest = z.infer<typeof confirmImportRequestSchema>;
export const importIdSchema = z.uuid({ error: "Importación inválida." });

/* --------------------------------- Cuentas y categorías --------------------------------- */

export function nameKey(s: string): string {
  return s.trim().toLowerCase();
}

export type FindAccountResult =
  | { ok: true; account: ImportAccountRef }
  | { ok: false; error: string };

export function findAccount(name: string, accounts: ImportAccountRef[]): FindAccountResult {
  const key = nameKey(name);
  const matches = accounts.filter((a) => nameKey(a.name) === key);
  const active = matches.filter((a) => !a.archived);
  if (active.length === 1) return { ok: true, account: active[0] };
  if (active.length > 1) {
    return {
      ok: false,
      error: `Hay más de una cuenta activa llamada «${name.trim()}». Renombra una para importar.`,
    };
  }
  if (matches.length > 0) return { ok: false, error: `La cuenta «${name.trim()}» está archivada.` };
  return { ok: false, error: `No existe la cuenta «${name.trim()}».` };
}

export type NewCategoryRef = { key: string; name: string; kind: CategoryKindValue };
export type FindCategoryResult =
  | { ok: true; category: ImportCategoryRef }
  | { ok: true; create: NewCategoryRef }
  | { ok: false; error: string };

const KIND_WORD: Record<CategoryKindValue, string> = { expense: "gasto", income: "ingreso" };

export function findCategory(
  name: string,
  kind: CategoryKindValue,
  categories: ImportCategoryRef[],
  createMissing: boolean,
): FindCategoryResult {
  const key = nameKey(name);
  const shown = name.trim();
  const same = categories.find((c) => c.kind === kind && nameKey(c.name) === key);
  if (same) {
    if (same.archived) return { ok: false, error: `La categoría «${shown}» está archivada.` };
    return { ok: true, category: same };
  }
  const other = categories.find((c) => c.kind !== kind && nameKey(c.name) === key);
  if (other) {
    return {
      ok: false,
      error: `La categoría «${shown}» es de ${KIND_WORD[other.kind]}, no de ${KIND_WORD[kind]}.`,
    };
  }
  if (!createMissing) {
    return {
      ok: false,
      error: `No existe la categoría «${shown}» de ${KIND_WORD[kind]}. Activa «Crear categorías faltantes» o créala en Categorías.`,
    };
  }
  if (shown.length > CATEGORY_NAME_MAX) {
    return {
      ok: false,
      error: `El nombre de categoría «${shown}» supera ${CATEGORY_NAME_MAX} caracteres.`,
    };
  }
  return { ok: true, create: { key: `${kind}:${key}`, name: shown, kind } };
}

/* ----------------------------- Normalización de una fila (cliente) ---------------------- */

export type ImportRowDisplay = {
  date: string;
  type: string;
  account: string;
  toAccount: string;
  category: string;
  amount: string;
  note: string;
};
export type NormalizedRow = {
  line: number;
  payload: ImportRowPayload | null;
  errors: string[];
  display: ImportRowDisplay;
  /** La categoría la sugirió el servidor (historial / reglas); se avisa en la vista previa. */
  categorySuggested?: boolean;
};

export function normalizeRawRow(raw: RawImportRow, accounts: ImportAccountRef[]): NormalizedRow {
  const c = raw.cells;
  const errors: string[] = [];

  const date = parseImportDate(c.date);
  if (!date.ok) errors.push(date.error);

  const typeText = cellText(c.type);
  const type = parseImportType(c.type);
  if (typeText === "") errors.push("Falta el tipo.");
  else if (!type) {
    errors.push(`Tipo inválido: «${typeText}». Usa Ingreso, Gasto o Transferencia (o I, G, T).`);
  }

  const accountName = cellText(c.account);
  let account: ImportAccountRef | null = null;
  if (accountName === "") errors.push("Falta la cuenta.");
  else {
    const r = findAccount(accountName, accounts);
    if (r.ok) account = r.account;
    else errors.push(r.error);
  }

  const toAccountName = cellText(c.toAccount);
  let toAccount: ImportAccountRef | null = null;
  if (type === "transfer") {
    if (toAccountName === "") errors.push("Falta la cuenta destino de la transferencia.");
    else {
      const r = findAccount(toAccountName, accounts);
      if (r.ok) {
        toAccount = r.account;
        if (account && account.id === toAccount.id) {
          errors.push("La cuenta destino debe ser distinta de la de origen.");
        }
      } else errors.push(r.error);
    }
  } else if (type && toAccountName !== "") {
    errors.push("En ingresos y gastos, «Cuenta destino» debe ir vacía.");
  }

  const categoryName = cellText(c.category);
  if (type === "transfer") {
    if (categoryName !== "") errors.push("En transferencias, «Categoría» debe ir vacía.");
  }

  const currencyText = cellText(c.currency).toUpperCase();
  if (currencyText !== "" && account && currencyText !== account.currency) {
    errors.push(
      `La moneda «${currencyText}» no coincide con la de la cuenta «${account.name}» (${account.currency}).`,
    );
  }

  let amountMinor: number | null = null;
  if (account) {
    const r = cellToMinor(c.amount, account.currency);
    if (r.ok) amountMinor = r.minor;
    else errors.push(`Monto: ${r.error}`);
  } else {
    const r = cellToMinor(c.amount, "USD");
    if (!r.ok && !/decimales/.test(r.error)) errors.push(`Monto: ${r.error}`);
  }

  let amountInMinor: number | null = null;
  if (type === "transfer" && account && toAccount && account.currency !== toAccount.currency) {
    if (cellText(c.amountIn) === "") {
      errors.push("Falta el monto destino (las cuentas tienen monedas distintas).");
    } else {
      const r = cellToMinor(c.amountIn, toAccount.currency);
      if (r.ok) amountInMinor = r.minor;
      else errors.push(`Monto destino: ${r.error}`);
    }
  }

  const noteText = cellText(c.note);
  if (noteText.length > TRANSACTION_NOTE_MAX) {
    errors.push(`La nota supera ${TRANSACTION_NOTE_MAX} caracteres.`);
  }

  if (errors.length > 0 || !date.ok || !type || !account || amountMinor === null) {
    return {
      line: raw.line,
      payload: null,
      errors,
      display: {
        date: cellText(c.date),
        type: typeText,
        account: accountName,
        toAccount: toAccountName,
        category: categoryName,
        amount: cellText(c.amount),
        note: noteText,
      },
    };
  }

  const payload: ImportRowPayload = {
    line: raw.line,
    date: date.iso,
    type,
    account: account.name,
    toAccount: type === "transfer" && toAccount ? toAccount.name : null,
    category: type === "transfer" || categoryName === "" ? null : categoryName,
    amountMinor,
    amountInMinor,
    currency: account.currency,
    toCurrency: type === "transfer" && toAccount ? toAccount.currency : null,
    note: noteText === "" ? null : noteText,
  };
  const amountLabel =
    amountInMinor !== null && toAccount
      ? `${formatMoney(amountMinor, account.currency)} → ${formatMoney(amountInMinor, toAccount.currency)}`
      : formatMoney(amountMinor, account.currency);
  return {
    line: raw.line,
    payload,
    errors,
    display: {
      date: formatIsoDmy(date.iso),
      type: IMPORT_TYPE_LABELS[type],
      account: account.name,
      toAccount: toAccount?.name ?? "",
      category: payload.category ?? "",
      amount: amountLabel,
      note: payload.note ?? "",
    },
  };
}

/* ----------------------- Resolución definitiva (cliente y servidor) --------------------- */

export type ImportResolveContext = {
  accounts: ImportAccountRef[];
  categories: ImportCategoryRef[];
  today: string;
  createMissingCategories: boolean;
};
export type ResolvedImportRow = {
  line: number;
  payload: ImportRowPayload;
  account: ImportAccountRef | null;
  toAccount: ImportAccountRef | null;
  category: ImportCategoryRef | null;
  newCategory: NewCategoryRef | null;
  errors: string[];
  duplicateOf: "db" | number | null; // número = línea de la primera aparición en el archivo
};

export function resolveImportRow(p: ImportRowPayload, ctx: ImportResolveContext): ResolvedImportRow {
  const errors: string[] = [];
  let account: ImportAccountRef | null = null;
  let toAccount: ImportAccountRef | null = null;
  let category: ImportCategoryRef | null = null;
  let newCategory: NewCategoryRef | null = null;

  const a = findAccount(p.account, ctx.accounts);
  if (a.ok) {
    account = a.account;
    if (account.currency !== p.currency) {
      errors.push(`La moneda de la cuenta «${account.name}» cambió. Vuelve a cargar el archivo.`);
    }
  } else errors.push(a.error);

  if (isTooFarInFuture(p.date, ctx.today)) errors.push("La fecha no puede ser posterior a mañana.");

  if (p.type === "transfer") {
    if (p.category !== null) errors.push("En transferencias, «Categoría» debe ir vacía.");
    if (p.toAccount === null) {
      errors.push("Falta la cuenta destino de la transferencia.");
    } else {
      const t = findAccount(p.toAccount, ctx.accounts);
      if (t.ok) {
        toAccount = t.account;
        if (account && account.id === toAccount.id) {
          errors.push("La cuenta destino debe ser distinta de la de origen.");
        }
        if (p.toCurrency !== toAccount.currency) {
          errors.push(
            `La moneda de la cuenta «${toAccount.name}» cambió. Vuelve a cargar el archivo.`,
          );
        } else if (account && account.currency === toAccount.currency) {
          if (p.amountInMinor !== null && p.amountInMinor !== p.amountMinor) {
            errors.push("Con la misma moneda, el monto enviado y recibido debe ser igual.");
          }
        } else if (account && p.amountInMinor === null) {
          errors.push("Falta el monto destino (las cuentas tienen monedas distintas).");
        }
      } else errors.push(t.error);
    }
  } else {
    if (p.toAccount !== null || p.toCurrency !== null || p.amountInMinor !== null) {
      errors.push("En ingresos y gastos, los datos de cuenta destino deben ir vacíos.");
    }
    if (p.category === null) {
      errors.push("Falta la categoría.");
    } else {
      const c = findCategory(p.category, p.type, ctx.categories, ctx.createMissingCategories);
      if (!c.ok) errors.push(c.error);
      else if ("category" in c) category = c.category;
      else newCategory = c.create;
    }
  }

  return { line: p.line, payload: p, account, toAccount, category, newCategory, errors, duplicateOf: null };
}

export function duplicateKey(r: ResolvedImportRow): string | null {
  if (r.errors.length > 0 || !r.account) return null;
  const p = r.payload;
  return `${p.date}|${r.account.id}|${p.type}|${p.amountMinor}|${p.note ?? ""}`;
}

export function markDuplicates(rows: ResolvedImportRow[], dbDuplicateLines: ReadonlySet<number>): void {
  const seen = new Map<string, number>();
  for (const r of rows) {
    r.duplicateOf = null;
    const key = duplicateKey(r);
    if (key === null) continue;
    const first = seen.get(key);
    if (dbDuplicateLines.has(r.line)) r.duplicateOf = "db";
    else if (first !== undefined) r.duplicateOf = first;
    if (first === undefined) seen.set(key, r.line);
  }
}

export type RowStatus = {
  status: "valid" | "warning" | "error";
  willImport: boolean;
  messages: string[];
};

export function rowStatus(
  r: ResolvedImportRow | null,
  normalizeErrors: string[],
  extraErrors: string[],
  options: ImportOptions,
): RowStatus {
  const errors = [...normalizeErrors, ...(r?.errors ?? []), ...extraErrors];
  if (errors.length > 0) return { status: "error", willImport: false, messages: errors };
  const messages: string[] = [];
  let skipped = false;
  if (r && r.duplicateOf !== null) {
    skipped = options.skipDuplicates;
    const base =
      r.duplicateOf === "db"
        ? "Posible duplicado: ya existe un movimiento igual."
        : `Posible duplicado: repite la fila ${r.duplicateOf}.`;
    messages.push(skipped ? `${base} No se importará.` : base);
  }
  if (r && r.newCategory) {
    messages.push(
      `Se creará la categoría «${r.newCategory.name}» (${r.newCategory.kind === "expense" ? "Gasto" : "Ingreso"}).`,
    );
  }
  return { status: messages.length > 0 ? "warning" : "valid", willImport: !skipped, messages };
}

/** Categorías nuevas a crear: solo de filas que se importan, únicas por clave (primera aparición). */
export function collectNewCategories(rows: ResolvedImportRow[]): NewCategoryRef[] {
  const out = new Map<string, NewCategoryRef>();
  for (const r of rows) {
    if (r.newCategory && !out.has(r.newCategory.key)) out.set(r.newCategory.key, r.newCategory);
  }
  return [...out.values()];
}

/* ------------------------------------- Vista previa ------------------------------------- */

export type ImportPreviewRow = {
  line: number;
  status: "valid" | "warning" | "error";
  willImport: boolean;
  messages: string[];
  display: ImportRowDisplay;
  payload: ImportRowPayload | null;
};
export type ImportPreview = {
  rows: ImportPreviewRow[];
  counts: { valid: number; warning: number; error: number; toImport: number };
};

export function buildImportPreview(
  normalized: NormalizedRow[],
  ctx: Omit<ImportResolveContext, "createMissingCategories">,
  options: ImportOptions,
  dbDuplicateLines: ReadonlySet<number>,
  serverErrors: ReadonlyMap<number, string[]>,
): ImportPreview {
  const fullCtx: ImportResolveContext = {
    ...ctx,
    createMissingCategories: options.createMissingCategories,
  };
  const resolvedByLine = new Map<number, ResolvedImportRow>();
  const resolvedList: ResolvedImportRow[] = [];
  for (const n of normalized) {
    if (!n.payload) continue;
    const r = resolveImportRow(n.payload, fullCtx);
    resolvedByLine.set(n.line, r);
    resolvedList.push(r);
  }
  markDuplicates(resolvedList, dbDuplicateLines);

  const rows: ImportPreviewRow[] = normalized.map((n) => {
    const s = rowStatus(resolvedByLine.get(n.line) ?? null, n.errors, serverErrors.get(n.line) ?? [], options);
    const suggested = n.categorySuggested === true && s.status !== "error";
    return {
      line: n.line,
      status: suggested ? "warning" : s.status,
      willImport: s.willImport,
      messages: suggested
        ? [`Categoría sugerida: «${n.payload?.category}». Revísala antes de importar.`, ...s.messages]
        : s.messages,
      display: n.display,
      payload: n.payload,
    };
  });
  const counts = { valid: 0, warning: 0, error: 0, toImport: 0 };
  for (const r of rows) {
    counts[r.status]++;
    if (r.willImport) counts.toImport++;
  }
  return { rows, counts };
}

/* ------------------------------ Plan del servidor y patas ------------------------------- */

export function planImport(
  rows: ImportRowPayload[],
  ctx: ImportResolveContext,
  skipDuplicates: boolean,
  dbDuplicateLines: ReadonlySet<number>,
): {
  errors: ImportRowIssue[];
  toInsert: ResolvedImportRow[];
  skippedDuplicates: number;
  newCategories: NewCategoryRef[];
} {
  const resolved = rows.map((p) => resolveImportRow(p, ctx));
  markDuplicates(resolved, dbDuplicateLines);
  const errors: ImportRowIssue[] = [];
  const toInsert: ResolvedImportRow[] = [];
  let skippedDuplicates = 0;
  for (const r of resolved) {
    if (r.errors.length > 0) errors.push({ line: r.line, messages: r.errors });
    else if (r.duplicateOf !== null && skipDuplicates) skippedDuplicates++;
    else toInsert.push(r);
  }
  return { errors, toInsert, skippedDuplicates, newCategories: collectNewCategories(toInsert) };
}

// Claves en snake_case: coinciden con las columnas de jsonb_to_recordset en src/server/imports.ts.
export type ImportLeg = {
  account_id: string;
  currency: CurrencyCode;
  category_id: string | null;
  new_category: boolean;
  type: ImportType;
  direction: "out" | "in" | null;
  amount_minor: number;
  occurred_at: string;
  note: string | null;
  group_id: string | null;
};

export function buildImportLegs(
  rows: ResolvedImportRow[],
  newCategoryIds: ReadonlyMap<string, string>,
  newId: () => string,
): ImportLeg[] {
  const legs: ImportLeg[] = [];
  for (const r of rows) {
    const p = r.payload;
    if (!r.account) throw new Error("Fila sin cuenta resuelta.");
    if (p.type === "transfer") {
      if (!r.toAccount || !p.toCurrency) throw new Error("Transferencia sin cuenta destino resuelta.");
      const groupId = newId();
      legs.push({
        account_id: r.account.id,
        currency: p.currency,
        category_id: null,
        new_category: false,
        type: "transfer",
        direction: "out",
        amount_minor: p.amountMinor,
        occurred_at: p.date,
        note: p.note,
        group_id: groupId,
      });
      legs.push({
        account_id: r.toAccount.id,
        currency: p.toCurrency,
        category_id: null,
        new_category: false,
        type: "transfer",
        direction: "in",
        amount_minor: p.amountInMinor ?? p.amountMinor,
        occurred_at: p.date,
        note: p.note,
        group_id: groupId,
      });
      continue;
    }
    let categoryId: string | null = null;
    if (r.category) categoryId = r.category.id;
    else if (r.newCategory) categoryId = newCategoryIds.get(r.newCategory.key) ?? null;
    if (!categoryId) throw new Error("Fila sin categoría resuelta.");
    legs.push({
      account_id: r.account.id,
      currency: p.currency,
      category_id: categoryId,
      new_category: r.newCategory !== null,
      type: p.type,
      direction: null,
      amount_minor: p.amountMinor,
      occurred_at: p.date,
      note: p.note,
      group_id: null,
    });
  }
  return legs;
}
