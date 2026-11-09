// Normalizadores puros de las respuestas JSON de Santander España. Sin red ni navegador.
import { createHash } from "node:crypto";
import { currencyExponent, isCurrencyCode } from "../../../../src/lib/money.ts";
import { isValidIsoDate } from "../../../../src/lib/transactions.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";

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
  nationalId: string | null;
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
      nationalId: str(acc.accountId) ?? str(ident?.nationalIdentification),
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

export function normalizeMovements(
  rows: SanRow[],
  currency: string,
): { movements: ExternalMovement[]; invalid: number; pii: string[] } {
  const movements: ExternalMovement[] = [];
  const pii: string[] = [];
  const seenIds = new Set<string>();
  const dupIdx = new Map<string, number>();
  let invalid = 0;
  for (const row of rows) {
    const signed = amountToMinor(row.amount, currency);
    const date = accountingDateToIso(row.accountingDate);
    if (row.currency !== currency || signed === null || signed === BigInt(0) || date === null) {
      invalid++;
      continue;
    }
    const description = normalizeDescription(String(row.description ?? ""));
    const dupKey = `${date}|${signed}|${description}`;
    const idx = dupIdx.get(dupKey) ?? 0;
    dupIdx.set(dupKey, idx + 1);
    const externalId =
      row.transactionId ??
      row.hash ??
      `san:${createHash("sha1")
        .update(`${date}|${signed}|${description}|${row.balanceAfter ?? ""}|${idx}`)
        .digest("hex")
        .slice(0, 32)}`;
    if (seenIds.has(externalId)) continue;
    seenIds.add(externalId);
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
    if (name) {
      movement.counterparty = { name };
      if (!/\bWISE\b/.test(name)) pii.push(name);
    }
    movements.push(movement);
  }
  return { movements, invalid, pii };
}

export function filterRange(ms: ExternalMovement[], range: DateRange): ExternalMovement[] {
  return ms.filter((m) => m.date >= range.from && m.date <= range.to);
}

export function oldestDate(rows: SanRow[]): string | null {
  let min: string | null = null;
  for (const r of rows) {
    const d = accountingDateToIso(r.accountingDate);
    if (d && (min === null || d < min)) min = d;
  }
  return min;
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
