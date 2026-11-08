// Detalle de actividades de wise.com: TODAS las rutas y nombres de campo supuestos viven aquí. Puro y tolerante: nunca lanza.
// La respuesta combinada de `activities/{id}/details` ({activityDetails, transfer, quotes, accounts}) quedó
// verificada con la corrida del 2026-11-08 (fixture `detail-combined-bs11.json`). Los `transfers`, `quotes` y
// `accounts` sueltos siguen siendo supuestos (ver fixtures/SOURCE.md).
import { displayExponent } from "../../../../src/lib/money.ts";
import { BankSyncError } from "../../core/errors.ts";
import { normalizeDescription } from "../../core/text.ts";

export type DetailKind = "activityDetails" | "transfer" | "quote" | "account";
export type DetailHit = { kind: DetailKind; id: string };
export type DetailBundle = {
  activityDetails: unknown | null;
  transfer: unknown | null;
  quotes: unknown[];
  accounts: unknown[];
};
export type MoneyValue = { minor: bigint; currency: string };
export type Funding = "balance" | "external";
export type RecipientInfo = {
  last4: string;
  currency: string | null;
  bankName: string | null;
  /** ownedByCustomer del recipient v2 (campo oficial); null si no viene como boolean. */
  ownedByCustomer: boolean | null;
  /** Nombre del destinatario para comparar con el titular; null si no hay. */
  holderName: string | null;
  /** Valores personales para ctx.redact: titular, IBAN/número, BIC, email, alias. */
  pii: string[];
};

// Campos supuestos (documentados aquí para los tests y para ajustarlos con la primera captura real).
export const SOURCE_VALUE_KEYS = ["sourceValue", "sourceAmount"] as const;
export const SOURCE_CURRENCY_KEYS = ["sourceCurrency"] as const;
export const TARGET_VALUE_KEYS = ["targetValue", "targetAmount"] as const;
export const TARGET_CURRENCY_KEYS = ["targetCurrency"] as const;
export const PAID_VALUE_KEYS = ["invoiceAmount"] as const;
export const FEE_VALUE_KEYS = ["feeAmount"] as const;
export const FUNDING_KEYS = [
  "payInMethod",
  "payIn",
  "payinMethod",
  "payInType",
  "fundingType",
  "fundingMethod",
  "paymentMethod",
  "payInOption",
] as const;
export const PREFERRED_FUNDING_KEYS = ["preferredPayIn"] as const;
export const TARGET_ACCOUNT_KEYS = [
  "targetAccount",
  "targetAccountId",
  "recipientId",
  "targetRecipientId",
] as const;
/** Campo oficial del recipient v2: "Indicates if recipient account belongs to profile owner". */
export const OWNED_KEY = "ownedByCustomer" as const;
export const DEPOSIT_BALANCE_KEYS = ["targetBalanceId", "balanceId"] as const;

// URLs

export function classifyDetailUrl(url: string): DetailHit | null {
  let pathname: string;
  try {
    const u = new URL(url);
    if (u.hostname !== "wise.com") return null;
    pathname = u.pathname;
  } catch {
    return null;
  }
  const rules: [DetailKind, RegExp][] = [
    ["activityDetails", /^\/gateway\/v\d+\/profiles\/\d+\/activities\/([^/]+)\/details\/?$/],
    ["transfer", /^\/gateway\/v\d+\/profiles\/\d+\/transfers\/(\d+)\/?$/],
    ["quote", /^\/gateway\/v\d+\/profiles\/\d+\/quotes\/([0-9a-fA-F-]{36})\/?$/],
    ["account", /^\/gateway\/v\d+\/accounts\/(\d+)\/?$/],
  ];
  for (const [kind, re] of rules) {
    const m = re.exec(pathname);
    if (m) return { kind, id: m[1] };
  }
  return null;
}

export function emptyDetailBundle(): DetailBundle {
  return { activityDetails: null, transfer: null, quotes: [], accounts: [] };
}

const MAX_PER_KIND = 5;

export function addDetailResponse(
  b: DetailBundle,
  hit: DetailHit,
  json: unknown,
  resourceId: string,
): void {
  switch (hit.kind) {
    case "transfer":
      if (hit.id === resourceId && b.transfer === null) b.transfer = json;
      break;
    case "activityDetails": {
      const o = obj(json);
      const combined = o !== null && ("transfer" in o || "quotes" in o || "accounts" in o);
      if (!combined) {
        if (b.activityDetails === null) b.activityDetails = json;
        break;
      }
      if (b.activityDetails === null) b.activityDetails = o.activityDetails ?? null;
      const t = obj(o.transfer);
      if (t && b.transfer === null && (t.id == null || String(t.id) === resourceId)) b.transfer = t;
      if (Array.isArray(o.quotes)) {
        for (const q of o.quotes) if (b.quotes.length < MAX_PER_KIND) b.quotes.push(q);
      }
      if (Array.isArray(o.accounts)) {
        for (const a of o.accounts) if (b.accounts.length < MAX_PER_KIND) b.accounts.push(a);
      }
      break;
    }
    case "quote":
      if (b.quotes.length < MAX_PER_KIND) b.quotes.push(json);
      break;
    case "account":
      if (b.accounts.length < MAX_PER_KIND) b.accounts.push(json);
      break;
  }
}

// Helpers

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function pick(o: Record<string, unknown> | null, keys: readonly string[]): unknown {
  if (!o) return undefined;
  for (const k of keys) {
    const v = o[k];
    if (v !== null && v !== undefined) return v;
  }
  return undefined;
}

function str(v: unknown): string | null {
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function currencyOf(v: unknown): string | null {
  return typeof v === "string" && /^[A-Z]{3}$/.test(v) ? v : null;
}

// Montos

/**
 * Decimal (number o string) → unidades menores, redondeando half away from zero al exponente de la moneda.
 * Solo strings y BigInt (nunca float). Lanza BankSyncError("provider") si el valor es inválido.
 */
export function decimalToMinorRounded(value: number | string, currency: string): bigint {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new BankSyncError("provider", "Monto no finito.");
    text = String(value);
  } else {
    text = value.trim();
  }
  if (/e/i.test(text)) throw new BankSyncError("provider", "Monto en notación exponencial.");
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new BankSyncError("provider", "Monto inválido.");
  const exp = displayExponent(currency);
  const frac = m[3] ?? "";
  const kept = frac.slice(0, exp).padEnd(exp, "0");
  let abs = BigInt(m[2] + kept);
  if (frac.length > exp && frac.charCodeAt(exp) >= 53) abs += BigInt(1);
  return m[1] ? -abs : abs;
}

export function toMoney(value: unknown, currency: string | null): MoneyValue | null {
  let raw = value;
  let cur = currency;
  const o = obj(value);
  if (o) {
    raw = pick(o, ["value", "amount"]);
    cur = currencyOf(o.currency) ?? currency;
  }
  if ((typeof raw !== "number" && typeof raw !== "string") || cur === null) return null;
  try {
    const minor = decimalToMinorRounded(raw, cur);
    return minor <= BigInt(0) ? null : { minor, currency: cur };
  } catch {
    return null;
  }
}

function sources(b: DetailBundle): Record<string, unknown>[] {
  return [obj(b.transfer), ...b.quotes.map(obj), obj(b.activityDetails)].filter(
    (o): o is Record<string, unknown> => o !== null,
  );
}

export function extractTransferAmounts(b: DetailBundle): {
  source: MoneyValue | null;
  target: MoneyValue | null;
} {
  let source: MoneyValue | null = null;
  let target: MoneyValue | null = null;
  for (const o of sources(b)) {
    if (!source) {
      source =
        toMoney(pick(o, SOURCE_VALUE_KEYS), currencyOf(pick(o, SOURCE_CURRENCY_KEYS))) ??
        toMoney(o.source, null);
    }
    if (!target) {
      target =
        toMoney(pick(o, TARGET_VALUE_KEYS), currencyOf(pick(o, TARGET_CURRENCY_KEYS))) ??
        toMoney(o.target, null);
    }
  }
  return { source, target };
}

/** Monto pagado (invoiceAmount, o sourceAmount + feeAmount) y comisión, ambos en la moneda de origen. */
export function extractPaidAndFee(b: DetailBundle): { paid: MoneyValue | null; fee: MoneyValue | null } {
  const t = obj(b.transfer);
  const cur = currencyOf(pick(t, SOURCE_CURRENCY_KEYS));
  if (!t || !cur) return { paid: null, fee: null };
  const fee = toMoney(pick(t, FEE_VALUE_KEYS), cur);
  const invoice = toMoney(pick(t, PAID_VALUE_KEYS), cur);
  const src = toMoney(pick(t, SOURCE_VALUE_KEYS), cur);
  const paid = invoice ?? (src && fee ? { minor: src.minor + fee.minor, currency: cur } : null);
  return { paid, fee };
}

export function hasDetailData(b: DetailBundle): boolean {
  return b.transfer !== null || b.quotes.length > 0 || b.accounts.length > 0 || b.activityDetails !== null;
}

/** ¿El id de la URL de `activities/{id}/details` corresponde a esta actividad? Nunca lanza. */
export function detailIdMatches(urlId: string, t: { activityId: string; resourceId: string }): boolean {
  let dec = urlId;
  try {
    dec = decodeURIComponent(urlId);
  } catch {
    dec = urlId;
  }
  if (dec === t.activityId || urlId === t.activityId || dec === t.resourceId) return true;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(dec)) return false;
  try {
    return Buffer.from(dec, "base64").toString("utf8").endsWith(`:${t.resourceId}`);
  } catch {
    return false;
  }
}

// Financiamiento

export function fundingFromValue(v: unknown): Funding | null {
  const raw = typeof v === "string" ? v : (str(obj(v)?.type) ?? null);
  if (raw === null) return null;
  const u = raw.toUpperCase();
  if (/BALANCE/.test(u)) return "balance";
  if (
    /BANK_TRANSFER|BANK|PISP|OPEN_BANKING|SWIFT|DIRECT_DEBIT|DEBIT|CARD|ACH|WIRE|TRUSTLY|IDEAL|SOFORT/.test(
      u,
    )
  ) {
    return "external";
  }
  return null;
}

/** Busca las claves en el primer nivel y en los objetos hijos directos (sin entrar a arrays). */
function fundingIn(o: Record<string, unknown>, keys: readonly string[], deep: boolean): Funding | null {
  const top = fundingFromValue(pick(o, keys));
  if (top) return top;
  if (!deep) return null;
  for (const child of Object.values(o)) {
    const c = obj(child);
    if (!c) continue;
    const f = fundingFromValue(pick(c, keys));
    if (f) return f;
  }
  return null;
}

export function extractFunding(b: DetailBundle): {
  explicit: Funding | null;
  preferred: Funding | null;
} {
  let explicit: Funding | null = null;
  for (const o of sources(b)) {
    explicit = fundingIn(o, FUNDING_KEYS, true);
    if (explicit) break;
  }
  if (explicit === null) {
    for (const q of b.quotes.map(obj)) {
      if (q && typeof q.funding === "string" && q.funding.toUpperCase() === "POST") {
        explicit = "external";
        break;
      }
    }
  }
  let preferred: Funding | null = null;
  for (const o of [obj(b.transfer), ...b.quotes.map(obj)]) {
    if (!o) continue;
    preferred = fundingIn(o, PREFERRED_FUNDING_KEYS, false);
    if (preferred) break;
  }
  return { explicit, preferred };
}

// Destinatario

export function selectRecipientAccount(b: DetailBundle): Record<string, unknown> | null {
  const ids: string[] = [];
  const addId = (v: unknown) => {
    const id = str(v);
    if (id !== null && !ids.includes(id)) ids.push(id);
  };
  addId(pick(obj(b.transfer), TARGET_ACCOUNT_KEYS));
  for (const q of b.quotes) addId(obj(q)?.targetAccount);
  for (const id of ids) {
    for (const acc of b.accounts) {
      const a = obj(acc);
      if (a && str(a.id) === id) return a;
    }
  }
  if (b.accounts.length === 1) return obj(b.accounts[0]);
  return null;
}

type DisplayField = { key: string; label: string; value: string };

function displayFields(a: Record<string, unknown>): DisplayField[] {
  if (!Array.isArray(a.displayFields)) return [];
  const out: DisplayField[] = [];
  for (const f of a.displayFields) {
    const o = obj(f);
    const value = str(o?.value);
    if (o && value) out.push({ key: str(o.key) ?? "", label: str(o.label) ?? "", value });
  }
  return out;
}

const NUMBER_FIELD_RE = /iban|account ?number|n[uú]mero de cuenta/i;
const BANK_FIELD_RE = /bank ?name|^bank$|banco/i;
const BIC_FIELD_RE = /bic|swift/i;

function firstStr(...vs: unknown[]): string | null {
  for (const v of vs) {
    const s = str(v);
    if (s) return s;
  }
  return null;
}

export function extractRecipient(b: DetailBundle): RecipientInfo | null {
  const a = selectRecipientAccount(b);
  if (!a) return null;
  const d = obj(a.details);
  const ub = obj(a.ultimateBeneficiary);
  const fields = displayFields(a);
  const fieldMatch = (re: RegExp) => fields.filter((f) => re.test(f.key) || re.test(f.label));

  const number = firstStr(
    d?.iban,
    d?.IBAN,
    a.iban,
    d?.accountNumber,
    a.accountNumber,
    d?.account_number,
    ub?.accountNumber,
    fieldMatch(NUMBER_FIELD_RE)[0]?.value,
  );

  let last4: string | null = null;
  for (const s of [a.accountSummary, a.longAccountSummary]) {
    const m = typeof s === "string" ? /(\d{4})\D*$/.exec(s) : null;
    if (m) {
      last4 = m[1];
      break;
    }
  }
  if (!last4 && number) {
    const clean = number.replace(/[^A-Za-z0-9]/g, "");
    if (clean.length >= 4) last4 = clean.slice(-4);
  }
  if (!last4) return null;

  const bankRaw = firstStr(
    d?.bankName,
    a.bankName,
    d?.bank_name,
    ub?.bankName,
    fieldMatch(BANK_FIELD_RE)[0]?.value,
  );
  const bankName = bankRaw ? bankRaw.replace(/\s+/g, " ").slice(0, 40) : null;

  const pii: string[] = [];
  const add = (v: unknown) => {
    const s = str(v);
    if (s) pii.push(s);
  };
  add(a.accountHolderName);
  add(d?.accountHolderName);
  if (typeof a.name === "string") add(a.name);
  else {
    const n = obj(a.name);
    for (const k of ["fullName", "givenName", "familyName", "middleName"]) add(n?.[k]);
  }
  add(obj(ub?.name)?.fullName);
  add(typeof ub?.name === "string" ? ub.name : null);
  add(a.email);
  add(d?.email);
  add(a.nickname);
  add(number);
  for (const v of [d?.bic, d?.BIC, d?.swiftCode, d?.swift, a.bic]) add(v);
  for (const f of fieldMatch(BIC_FIELD_RE)) add(f.value);
  for (const f of fieldMatch(NUMBER_FIELD_RE)) add(f.value);

  const owned = a[OWNED_KEY];
  let ownedByCustomer: boolean | null = typeof owned === "boolean" ? owned : null;
  if (ownedByCustomer === null) {
    const id = str(a.id);
    const quotes = b.quotes.map(obj).filter((q): q is Record<string, unknown> => q !== null);
    const q =
      quotes.find((x) => id !== null && str(x.targetAccount) === id) ??
      (quotes.length === 1 ? quotes[0] : undefined);
    const qo = q?.targetAccountDetailsOwnedByProfile;
    if (typeof qo === "boolean") ownedByCustomer = qo;
  }
  const holderName = firstStr(
    obj(a.name)?.fullName,
    typeof a.name === "string" ? a.name : null,
    a.accountHolderName,
    d?.accountHolderName,
    obj(ub?.name)?.fullName,
  );

  return {
    last4,
    currency: currencyOf(a.currency),
    bankName,
    ownedByCustomer,
    holderName,
    pii: [...new Set(pii.filter((p) => p.length >= 4))],
  };
}

/** Tokens de nombre: NFD sin diacríticos, MAYÚSCULAS, solo A-Z/Ñ, tokens de ≥ 2 letras. */
function nameTokenSet(s: string): string[] {
  return normalizeDescription(s)
    .replace(/[^A-ZÑ ]/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2);
}

/** true si los nombres coinciden: mismos tokens, o el más corto (≥ 2 tokens) está contenido en el otro. */
export function holderNameMatches(a: string, b: string): boolean {
  const ta = new Set(nameTokenSet(a));
  const tb = new Set(nameTokenSet(b));
  if (ta.size === 0 || tb.size === 0) return false;
  const [short, long] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  if (short.size < 2) return false;
  for (const t of short) if (!long.has(t)) return false;
  return true;
}

export type Ownership = "own" | "third_party" | "unknown";

/** D-f: ownedByCustomer → comparación de nombre con holderNames → unknown. */
export function recipientOwnership(r: RecipientInfo, holderNames: readonly string[]): Ownership {
  if (r.ownedByCustomer === true) return "own";
  if (r.ownedByCustomer === false) return "third_party";
  const name = r.holderName;
  if (name && holderNames.length > 0) {
    return holderNames.some((h) => holderNameMatches(h, name)) ? "own" : "third_party";
  }
  return "unknown";
}

/**
 * GET de perfil en wise.com: /gateway/vN/profiles o /gateway/vN/profiles/{id}.
 * Supuesto: la forma no está verificada (ver fixtures/SOURCE.md).
 */
export function isProfileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.hostname !== "wise.com") return false;
    return /^\/gateway\/v\d+\/profiles(\/\d+)?\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

export const HOLDER_NAME_KEYS = ["fullName", "name"] as const;

/** Nombres del titular en respuestas de perfil (objeto o array). Tolerante; nunca lanza. */
export function extractHolderNames(jsons: readonly unknown[], profileId: string | null): string[] {
  const out: string[] = [];
  const join = (o: Record<string, unknown> | null) => {
    const f = str(o?.firstName);
    const l = str(o?.lastName);
    return f && l ? `${f} ${l}` : null;
  };
  for (const json of jsons) {
    for (const x of Array.isArray(json) ? json : [json]) {
      const o = obj(x);
      if (!o) continue;
      const id = str(o.id);
      if (profileId !== null && id !== null && id !== profileId) continue;
      const details = obj(o.details);
      const cands = [
        str(o.fullName),
        typeof o.name === "string" ? o.name : null,
        join(details),
        str(details?.name),
        str(details?.fullName),
        join(o),
      ];
      for (const c of cands) {
        const t = c?.trim();
        if (t && t.length >= 4 && !out.includes(t)) out.push(t);
      }
    }
  }
  return out;
}

export function extractDepositBalanceId(b: DetailBundle): string | null {
  const transfer = obj(b.transfer);
  for (const o of [transfer, obj(transfer?.details), obj(b.activityDetails)]) {
    const id = str(pick(o, DEPOSIT_BALANCE_KEYS));
    if (id) return id;
  }
  return null;
}
