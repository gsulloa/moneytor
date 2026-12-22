// Normalizadores puros de las respuestas JSON de Santander España. Sin red ni navegador.
import { createHash } from "node:crypto";
import { currencyExponent, isCurrencyCode } from "../../../../src/lib/money.ts";
import { isValidIsoDate } from "../../../../src/lib/transactions.ts";
import type { BankBalanceReport, DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { holderNameMatches, normalizeDescription } from "../../core/text.ts";
import { SAN_ACCOUNTS_PATH, SAN_API, SAN_HOST, SAN_NEVER_CLICK, SAN_PROMO } from "./config.ts";

const IBAN_FULL_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;
const IBAN_IN_PATH_RE = /[A-Z]{2}\d{2}[A-Z0-9]{10,30}/g;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** number con signo → unidades menores (bigint) sin float; null si tiene decimales de más o no es válido. */
export function amountToMinor(value: unknown, currency: string): bigint | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (!isCurrencyCode(currency)) return null;
  const exp = currencyExponent(currency);
  const fixed = value.toFixed(exp);
  if (!/^-?\d+(\.\d+)?$/.test(fixed)) return null;
  if (Number(fixed) !== value) return null;
  const minor = BigInt(fixed.replace(".", ""));
  if (minor > MAX_SAFE || minor < -MAX_SAFE) return null;
  return minor;
}

/** Fecha contable: primeros 10 caracteres del string (respeta la zona; nunca `new Date()`). */
export function accountingDateToIso(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(s);
  if (!m || !isValidIsoDate(m[1])) return null;
  return m[1];
}

export function iban4(iban: string): string {
  return iban.replace(/[^A-Za-z0-9]/g, "").slice(-4);
}
export const accountRef = (iban: string): string => `santander-es:cc:${iban4(iban)}`;

export type SanAccount = {
  iban: string;
  ref: string;
  alias: string;
  currency: string;
};

export function parseGp(json: unknown): { accounts: SanAccount[]; creditCount: number } | null {
  if (!isObj(json) || !isObj(json.accounts) || !Array.isArray(json.accounts.list)) return null;
  const accounts: SanAccount[] = [];
  for (const entry of json.accounts.list) {
    const acc = isObj(entry) && isObj(entry.account) ? entry.account : null;
    if (!acc || acc.typeCode !== "current") continue;
    const ident = isObj(acc.accountIdentification) ? acc.accountIdentification : null;
    const iban = str(ident?.internationalIdentification);
    if (!iban || !IBAN_FULL_RE.test(iban)) continue;
    const balances = Array.isArray(acc.balances) ? acc.balances : [];
    const b0 = isObj(balances[0]) ? balances[0] : null;
    const cur = b0 && isObj(b0.amount) ? str(b0.amount.currency) : null;
    const currency = cur ?? "EUR";
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    const access = isObj(acc.channelAccessAgreementInformation)
      ? acc.channelAccessAgreementInformation
      : null;
    accounts.push({
      iban,
      ref: accountRef(iban),
      alias: str(access?.alias) ?? "Cuenta",
      currency,
    });
  }
  const creditCount =
    isObj(json.creditAccounts) && Array.isArray(json.creditAccounts.list)
      ? json.creditAccounts.list.length
      : 0;
  return { accounts, creditCount };
}

export function toExternalAccount(a: SanAccount): ExternalAccount {
  return {
    ref: a.ref,
    name: `Santander ${a.alias} ··${iban4(a.iban)}`,
    kind: "checking",
    currency: a.currency,
  };
}

export function parseAccountHolder(json: unknown): string | null {
  return isObj(json) ? str(json.holder) : null;
}

export type SanRow = {
  transactionId: string | null;
  hash: string | null;
  accountingDate: unknown;
  description: unknown;
  amount: unknown;
  currency: unknown;
  balanceAfter: unknown;
};
export type SanPage = {
  iban: string | null;
  rows: SanRow[];
  next: string | null;
  scaRequired: boolean;
};

export function parseTransactionsPage(json: unknown): SanPage | null {
  if (!isObj(json) || !Array.isArray(json.transactionsDataList)) return null;
  const rows: SanRow[] = [];
  for (const item of json.transactionsDataList) {
    const d = isObj(item) && isObj(item.transactionDetails) ? item.transactionDetails : null;
    if (!d) continue;
    const amount = isObj(d.amount) ? d.amount : {};
    const bal = isObj(d.balanceResult) ? d.balanceResult : {};
    rows.push({
      transactionId: str(d.transactionId),
      hash: str(d.hash),
      accountingDate: d.accountingDate,
      description: d.description,
      amount: amount.amount,
      currency: amount.currencyCode,
      balanceAfter: bal.amount,
    });
  }
  const links = isObj(json._links) ? json._links : {};
  return {
    iban: str(json.accountId),
    rows,
    next: str(links._next),
    scaRequired: json.scaInfo !== null && json.scaInfo !== undefined,
  };
}

export function counterpartyOf(description: string): string | null {
  const d = normalizeDescription(description);
  const m = /A FAVOR DE (.+?) CONCEPTO/.exec(d) ?? /TRANSFERENCIA INMEDIATA DE (.+?), CONCEPTO/.exec(d);
  const name = m?.[1]?.trim();
  return name ? name : null;
}

/** Id estable entre sesiones: fecha|monto con signo|glosa normalizada|índice entre iguales. Nunca usa ids de la API. */
export function stableSanId(date: string, signed: bigint, description: string, idx: number): string {
  return `san2:${createHash("sha1").update(`${date}|${signed}|${description}|${idx}`).digest("hex").slice(0, 32)}`;
}

export function normalizeMovements(
  rows: SanRow[],
  currency: string,
  holder?: string | null,
): { movements: ExternalMovement[]; invalid: number; duplicates: number } {
  const movements: ExternalMovement[] = [];
  const seenRaw = new Set<string>();
  const dupIdx = new Map<string, number>();
  let invalid = 0;
  let duplicates = 0;
  for (const row of rows) {
    const signed = amountToMinor(row.amount, currency);
    const date = accountingDateToIso(row.accountingDate);
    if (row.currency !== currency || signed === null || signed === BigInt(0) || date === null) {
      invalid++;
      continue;
    }
    const description = normalizeDescription(String(row.description ?? ""));
    // Ids de la API: solo estables dentro de una sesión; sirven para descartar filas repetidas entre páginas.
    const rawKey = row.transactionId ?? row.hash;
    if (rawKey !== null) {
      if (seenRaw.has(rawKey)) {
        duplicates++;
        continue;
      }
      seenRaw.add(rawKey);
    }
    const dupKey = `${date}|${signed}|${description}`;
    const idx = dupIdx.get(dupKey) ?? 0;
    dupIdx.set(dupKey, idx + 1);
    const externalId = stableSanId(date, signed, description, idx);
    const movement: ExternalMovement = {
      externalId,
      date,
      amountMinor: signed < BigInt(0) ? -signed : signed,
      direction: signed < BigInt(0) ? "out" : "in",
      description,
      status: "posted",
      raw: row,
    };
    const name = counterpartyOf(description);
    if (name) movement.counterparty = { name };
    if (name && holder && holderNameMatches(holder, name)) movement.ownTransfer = true;
    movements.push(movement);
  }
  return { movements, invalid, duplicates };
}

/** Separa los movimientos dentro del rango (bordes incluidos) y cuenta los anteriores y posteriores. */
export function splitRange(
  ms: ExternalMovement[],
  range: DateRange,
): { inRange: ExternalMovement[]; before: number; after: number } {
  const inRange: ExternalMovement[] = [];
  let before = 0;
  let after = 0;
  for (const m of ms) {
    if (m.date < range.from) before++;
    else if (m.date > range.to) after++;
    else inRange.push(m);
  }
  return { inRange, before, after };
}

export type SanStop =
  | "reached_from"
  | "no_more_pages"
  | "max_pages"
  | "no_offset"
  | "no_link"
  | "page_timeout";

/** Detención que deja movimientos sin leer por un problema (no por haber llegado a `from` o al final). */
export function isIncompleteStop(s: SanStop): boolean {
  return s === "max_pages" || s === "no_offset" || s === "no_link" || s === "page_timeout";
}

export function oldestDate(rows: SanRow[]): string | null {
  let min: string | null = null;
  for (const r of rows) {
    const d = accountingDateToIso(r.accountingDate);
    if (d && (min === null || d < min)) min = d;
  }
  return min;
}

function newestDate(rows: SanRow[]): string | null {
  let max: string | null = null;
  for (const r of rows) {
    const d = accountingDateToIso(r.accountingDate);
    if (d && (max === null || d > max)) max = d;
  }
  return max;
}

export type SanBalance = {
  source: "account" | "transactions";
  asOf?: string; // YYYY-MM-DD, solo con source "transactions"
  report: BankBalanceReport;
};

/**
 * Saldo de la cuenta activa: primero `mainBalance` de la ficha (saldo de hoy); si no, el saldo tras el
 * movimiento más reciente de la primera página (con su fecha). Nunca lanza; null si no hay saldo fiable.
 */
export function pickSanBalance(input: {
  account: unknown;
  firstPage: SanPage | null;
  iban: string;
  currency: string;
}): SanBalance | null {
  const { account, firstPage, iban, currency } = input;
  if (isObj(account) && str(account.accountId) === iban && isObj(account.mainBalance)) {
    const mb = account.mainBalance;
    if (mb.currencyCode === currency) {
      const balanceMinor = amountToMinor(mb.amount, currency);
      if (balanceMinor !== null) return { source: "account", report: { kind: "balance", balanceMinor } };
    }
  }
  if (firstPage && firstPage.iban === iban && firstPage.rows.length > 0) {
    const r0 = firstPage.rows[0];
    const d0 = accountingDateToIso(r0.accountingDate);
    if (d0 !== null && newestDate(firstPage.rows) === d0 && r0.currency === currency) {
      const balanceMinor = amountToMinor(r0.balanceAfter, currency);
      if (balanceMinor !== null) {
        return { source: "transactions", asOf: d0, report: { kind: "balance", balanceMinor } };
      }
    }
  }
  return null;
}

const SCRUB_KEYS = new Set(["holder", "destName", "sourceIBAN", "destIBAN"]);

/** Copia JSON sin el IBAN (→ `****<last4>`) y sin holder/destName/sourceIBAN/destIBAN. */
export function scrubCapture(json: unknown, iban: string | null): unknown {
  const masked = iban ? `****${iban4(iban)}` : null;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return iban && masked ? v.split(iban).join(masked) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) {
      const out: Obj = {};
      for (const [k, val] of Object.entries(v)) {
        out[k] = SCRUB_KEYS.has(k) && val !== null && val !== undefined ? "[redactado]" : walk(val);
      }
      return out;
    }
    return v;
  };
  return walk(json);
}

/** URL → ruta con el IBAN como `{IBAN}` y sin query (para logs). */
export function pathTemplate(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split("?")[0];
  }
  return path.replace(IBAN_IN_PATH_RE, "{IBAN}");
}

export type SanApiMatch =
  | { kind: "gp" }
  | { kind: "account" }
  | { kind: "transactions"; offset: string | null };

/** Clasifica una URL de la API de Santander (anclada: `oneweb_gp/debts/timeline/gp` no calza). */
export function matchSanApi(url: string): SanApiMatch | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== SAN_HOST) return null;
  if (SAN_API.gp.test(u.pathname)) return { kind: "gp" };
  if (SAN_API.account.test(u.pathname)) return { kind: "account" };
  if (SAN_API.transactions.test(u.pathname)) {
    return { kind: "transactions", offset: u.searchParams.get("_offset") };
  }
  return null;
}

/** ¿La URL está en /oneweb/accounts o bajo ella? */
export function isAccountsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.hostname !== SAN_HOST) return false;
    const path = u.pathname.replace(/\/$/, "");
    return path === SAN_ACCOUNTS_PATH || path.startsWith(`${SAN_ACCOUNTS_PATH}/`);
  } catch {
    return false;
  }
}

/** Cuenta construida desde la primera página de movimientos (si la posición global no sirvió). */
export function accountFromTransactions(page: SanPage | null): SanAccount | null {
  const iban = page?.iban;
  if (!page || !iban || !IBAN_FULL_RE.test(iban)) return null;
  const cur = page.rows[0]?.currency;
  const currency = typeof cur === "string" && /^[A-Z]{3}$/.test(cur) ? cur : "EUR";
  return { iban, ref: accountRef(iban), alias: "Cuenta", currency };
}

/** Claves de primer nivel de un JSON (sin valores) para ver una forma nueva sin datos personales. */
export function topLevelKeys(json: unknown, max = 30): string[] {
  if (isObj(json)) return Object.keys(json).slice(0, max);
  if (Array.isArray(json)) return ["[array]"];
  return [];
}

export type ApiLog = {
  push(entry: string): void;
  /** Desde aquí las entradas van al tramo «after». */
  markNav(): void;
  snapshot(): { before: string[]; after: string[]; dropped: number };
};

export function createApiLog(opts: { before: number; after: number }): ApiLog {
  const before: string[] = [];
  const after: string[] = [];
  let navigated = false;
  let dropped = 0;
  return {
    push(entry) {
      if (!navigated) {
        if (before.length < opts.before) before.push(entry);
        else dropped++;
        return;
      }
      after.push(entry);
      if (after.length > opts.after) {
        after.shift();
        dropped++;
      }
    },
    markNav() {
      navigated = true;
    },
    snapshot() {
      return { before: [...before], after: [...after], dropped };
    },
  };
}

/** ¿Un botón con este nombre jamás debe clicarse? */
export function isForbiddenClick(name: string): boolean {
  if (SAN_PROMO.neverText.test(name)) return true;
  const low = name.toLowerCase();
  return SAN_NEVER_CLICK.some((n) => low.includes(n.toLowerCase()));
}
