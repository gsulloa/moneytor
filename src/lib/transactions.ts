import { z } from "zod";
import type { CategoryKindValue } from "./categories";
import type { CurrencyCode } from "./money";
import type { ReversalInfo } from "./reversals";

export const ENTRY_TYPES = ["expense", "income"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
export type TransactionTypeValue = EntryType | "transfer";
export const TRANSFER_DIRECTIONS = ["out", "in"] as const;
export type TransferDirectionValue = (typeof TRANSFER_DIRECTIONS)[number];
export const ENTRY_TYPE_LABELS: Record<EntryType, string> = {
  expense: "Gasto",
  income: "Ingreso",
};
export const TRANSACTIONS_PAGE_SIZE = 50;
export const TRANSACTION_NOTE_MAX = 500;

export type AccountOption = {
  id: string;
  name: string;
  currency: string;
  archived: boolean;
};
export type CategoryOption = {
  id: string;
  name: string;
  kind: CategoryKindValue;
  color: string | null;
  icon: string | null;
  archived: boolean;
};
export type TransferCounterpart = {
  accountId: string;
  accountName: string;
  currency: string;
  archived: boolean;
  amountMinor: number;
};
export type TransactionListItem = {
  id: string;
  type: TransactionTypeValue;
  amountMinor: number;
  occurredAt: string; // "YYYY-MM-DD"
  note: string | null;
  source: string | null; // null = manual; "bank-sync:<proveedor>"
  account: { id: string; name: string; currency: string; archived: boolean };
  category: {
    id: string;
    name: string;
    kind: CategoryKindValue;
    color: string | null;
    icon: string | null;
    archived: boolean;
  } | null;
  transferGroupId: string | null;
  transferDirection: TransferDirectionValue | null;
  counterpart: TransferCounterpart | null; // solo transfer: la otra pata
  receiptId: string | null; // ticket enlazado (a lo sumo uno, por receipts_transaction_id_uq)
  reversal: ReversalInfo | null; // #110: grupo de reverso/devoluciones
  appConverted: boolean; // #89: transferencia nacida de "Convertir en transferencia" (alguna pata marcada)
};

export type TransferLeg = {
  accountId: string;
  accountName: string;
  currency: string;
  archived: boolean;
  amountMinor: number;
};

/** Ordena las dos patas de una fila transfer en origen/destino. null si no es transfer o falta la contraparte. */
export function transferLegs(t: TransactionListItem): { from: TransferLeg; to: TransferLeg } | null {
  if (t.type !== "transfer" || !t.counterpart || !t.transferDirection) return null;
  const self: TransferLeg = {
    accountId: t.account.id,
    accountName: t.account.name,
    currency: t.account.currency,
    archived: t.account.archived,
    amountMinor: t.amountMinor,
  };
  const other: TransferLeg = { ...t.counterpart };
  return t.transferDirection === "out" ? { from: self, to: other } : { from: other, to: self };
}
export type TransactionFilters = {
  accountId?: string;
  categoryId?: string;
  /** `category=none`: ingresos/gastos sin categoría o en «Por categorizar». */
  uncategorized?: boolean;
  from?: string;
  to?: string;
};
export type TransactionCursor = { occurredAt: string; id: string };
export type TransactionInput = {
  type: EntryType;
  accountId: string;
  categoryId: string;
  amountMinor: number;
  occurredAt: string;
  note: string | null;
  currency: CurrencyCode;
};
export type TransactionFormField =
  | "type"
  | "accountId"
  | "categoryId"
  | "amount"
  | "occurredAt"
  | "note";
export type SaveTransactionResult =
  | { ok: true; message: string }
  | {
      ok: false;
      message: string;
      fieldErrors?: Partial<Record<TransactionFormField, string>>;
    };
export type TransferInput = {
  fromAccountId: string;
  toAccountId: string;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;
  amountOutMinor: number;
  amountInMinor: number;
  occurredAt: string;
  note: string | null;
};
export type TransferFormField =
  | "fromAccountId"
  | "toAccountId"
  | "amount"
  | "amountIn"
  | "occurredAt"
  | "note";
export type SaveTransferResult =
  | { ok: true; message: string }
  | {
      ok: false;
      message: string;
      fieldErrors?: Partial<Record<TransferFormField, string>>;
    };
export type TransactionActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, day] = s.split("-").map(Number);
  if (y < 1900 || y > 2100) return false;
  const d = new Date(Date.UTC(y, m - 1, day));
  return d.getUTCFullYear() === y && d.getUTCMonth() === m - 1 && d.getUTCDate() === day;
}

export const isoDateSchema = z.string().refine(isValidIsoDate, { error: "Fecha inválida." });
export const transactionIdSchema = z.uuid({ error: "Movimiento inválido." });
export const transferGroupIdSchema = z.uuid({ error: "Transferencia inválida." });

export function encodeCursor(c: TransactionCursor): string {
  return `${c.occurredAt}_${c.id}`;
}

export function decodeCursor(raw: string | undefined): TransactionCursor | null {
  if (!raw) return null;
  const m = /^(\d{4}-\d{2}-\d{2})_([0-9a-fA-F-]{36})$/.exec(raw);
  if (!m) return null;
  if (!isValidIsoDate(m[1])) return null;
  if (!z.uuid().safeParse(m[2]).success) return null;
  return { occurredAt: m[1], id: m[2].toLowerCase() };
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function parseTransactionSearchParams(
  raw: Record<string, string | string[] | undefined>,
): { filters: TransactionFilters; cursor: TransactionCursor | null } {
  const filters: TransactionFilters = {};
  const account = first(raw.account);
  if (account && z.uuid().safeParse(account).success) filters.accountId = account;
  const category = first(raw.category);
  if (category === "none") filters.uncategorized = true;
  else if (category && z.uuid().safeParse(category).success) filters.categoryId = category;
  const from = first(raw.from);
  if (from && isValidIsoDate(from)) filters.from = from;
  const to = first(raw.to);
  if (to && isValidIsoDate(to)) filters.to = to;
  return { filters, cursor: decodeCursor(first(raw.cursor)) };
}

export function buildMovimientosHref(
  filters: TransactionFilters,
  cursor?: TransactionCursor | null,
): string {
  const qs = new URLSearchParams();
  if (filters.accountId) qs.set("account", filters.accountId);
  if (filters.uncategorized) qs.set("category", "none");
  else if (filters.categoryId) qs.set("category", filters.categoryId);
  if (filters.from) qs.set("from", filters.from);
  if (filters.to) qs.set("to", filters.to);
  if (cursor) qs.set("cursor", encodeCursor(cursor));
  const s = qs.toString();
  return s ? `/movimientos?${s}` : "/movimientos";
}

export function hasActiveFilters(f: TransactionFilters): boolean {
  return !!(f.accountId || f.categoryId || f.uncategorized || f.from || f.to);
}

const DATE_FORMAT = new Intl.DateTimeFormat("es-CL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function formatTransactionDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return DATE_FORMAT.format(new Date(Date.UTC(y, m - 1, d)));
}

// Solo se llama desde el formulario cliente (fecha local del navegador).
export function todayIsoDate(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${mm}-${dd}`;
}
