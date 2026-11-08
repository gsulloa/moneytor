// Normalizadores puros del proveedor Wise (API oficial). Sin red, sin disco.
import { createHash } from "node:crypto";
import { z } from "zod";
import { displayExponent } from "../../../../src/lib/money.ts";
import { APP_TIME_ZONE, addDays, todayInTimeZone } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";

const money = z.object({ value: z.number(), currency: z.string() });

const profileSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  businessName: z.string().nullish(),
});

const balanceSchema = z.object({
  id: z.number().int(),
  currency: z.string(),
  type: z.string(),
});

const txSchema = z.object({
  type: z.string(),
  date: z.string(),
  referenceNumber: z.string(),
  amount: money,
  totalFees: money.nullish(),
  exchangeDetails: z
    .object({ forAmount: money.nullish(), rate: z.number().nullish() })
    .nullish(),
  details: z.object({
    type: z.string(),
    description: z.string().nullish(),
    senderName: z.string().nullish(),
    paymentReference: z.string().nullish(),
    merchant: z.object({ name: z.string().nullish() }).nullish(),
    sourceAmount: money.nullish(),
    targetAmount: money.nullish(),
    rate: z.number().nullish(),
  }),
});

const statementSchema = z.object({
  accountHolder: z
    .object({ firstName: z.string().nullish(), lastName: z.string().nullish() })
    .nullish(),
  transactions: z.array(txSchema),
});

export const STATEMENT_MAX_DAYS = 469;
export type WiseProfileType = "personal" | "business";
export type WiseProfile = { id: number; type: WiseProfileType; holderNames: string[] };
export type WiseBalance = { id: number; currency: string };
export type WiseStatementTx = z.infer<typeof txSchema>;
export type WiseStatement = { holderNames: string[]; transactions: WiseStatementTx[] };
export type StatementWindow = { intervalStart: string; intervalEnd: string };

function validate<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`)
      .join("; ");
    throw new BankSyncError("provider", `Respuesta inesperada de Wise (${what}): ${detail}`);
  }
  return parsed.data;
}

function holderName(h: { firstName?: string | null; lastName?: string | null } | null | undefined): string[] {
  if (!h) return [];
  const full = `${h.firstName ?? ""} ${h.lastName ?? ""}`.trim();
  return full ? [full] : [];
}

export function parseProfileType(value: string | undefined): WiseProfileType {
  const v = (value ?? "personal").trim().toLowerCase() || "personal";
  if (v !== "personal" && v !== "business") {
    throw new BankSyncError(
      "config",
      `--profile debe ser personal o business (recibido «${value}»).`,
    );
  }
  return v;
}

export function parseProfiles(raw: unknown): WiseProfile[] {
  const list = validate(z.array(profileSchema), raw, "perfiles");
  const out: WiseProfile[] = [];
  for (const p of list) {
    const t = p.type.toLowerCase();
    if (t === "personal") out.push({ id: p.id, type: "personal", holderNames: holderName(p) });
    else if (t === "business") out.push({ id: p.id, type: "business", holderNames: [] });
  }
  return out;
}

export function pickProfile(profiles: WiseProfile[], type: WiseProfileType): WiseProfile {
  const same = profiles.filter((p) => p.type === type);
  if (same.length === 0) {
    throw new BankSyncError(
      "config",
      `Tu cuenta Wise no tiene un perfil ${type}. Usa --profile ${type === "personal" ? "business" : "personal"} si corresponde.`,
    );
  }
  if (same.length > 1) {
    throw new BankSyncError(
      "config",
      `Hay varios perfiles ${type} en tu cuenta Wise; no está soportado aún.`,
    );
  }
  return same[0];
}

export function parseBalances(raw: unknown): WiseBalance[] {
  return validate(z.array(balanceSchema), raw, "balances")
    .filter((b) => b.type.toUpperCase() === "STANDARD")
    .map((b) => ({ id: b.id, currency: b.currency }));
}

/** Clave corta y estable del perfil (8 hex). Evita el profileId (≥ 9 dígitos) en los refs. */
export function wiseProfileKey(profileId: number | string): string {
  return createHash("sha1").update(String(profileId)).digest("hex").slice(0, 8);
}

export function accountRef(profileId: number | string, currency: string): string {
  return `wise:${wiseProfileKey(profileId)}:${currency}`;
}

export function wiseAccounts(
  profile: WiseProfile,
  balances: WiseBalance[],
): { accounts: ExternalAccount[]; balanceByRef: Map<string, WiseBalance> } {
  const sorted = [...balances].sort((a, b) => a.currency.localeCompare(b.currency));
  const balanceByRef = new Map<string, WiseBalance>();
  const accounts = sorted.map((b): ExternalAccount => {
    const ref = accountRef(profile.id, b.currency);
    balanceByRef.set(ref, b);
    return {
      ref,
      name: `Wise ${b.currency}${profile.type === "business" ? " (empresa)" : ""}`,
      kind: "wallet",
      currency: b.currency,
    };
  });
  return { accounts, balanceByRef };
}

export function parseStatement(raw: unknown): WiseStatement {
  const st = validate(statementSchema, raw, "extracto");
  return { holderNames: holderName(st.accountHolder), transactions: st.transactions };
}

function numberToPlain(v: number): string {
  const s = String(v);
  if (!Number.isFinite(v) || /e/i.test(s)) {
    throw new BankSyncError("provider", `Monto de Wise con formato no soportado: ${s}`);
  }
  return s;
}

export function decimalToMinor(value: number | string, currency: string): bigint {
  const s = typeof value === "number" ? numberToPlain(value) : value.trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new BankSyncError("provider", `Monto de Wise inválido: ${s}`);
  const exp = displayExponent(currency);
  const neg = m[1] === "-";
  const int = m[2];
  let frac = m[3] ?? "";
  if (frac.length > exp) {
    if (!/^0*$/.test(frac.slice(exp))) {
      throw new BankSyncError(
        "provider",
        `El monto ${s} ${currency} tiene más decimales que los ${exp} de la moneda`,
      );
    }
    frac = frac.slice(0, exp);
  }
  const abs = BigInt(int + frac.padEnd(exp, "0"));
  if (abs === BigInt(0)) return BigInt(0);
  return neg ? -abs : abs;
}

export function minorToDecimal(minor: bigint, currency: string): string {
  const abs = minor < BigInt(0) ? -minor : minor;
  const exp = displayExponent(currency);
  if (exp === 0) return abs.toString();
  const s = abs.toString().padStart(exp + 1, "0");
  return `${s.slice(0, -exp)}.${s.slice(-exp)}`;
}

export function wiseDate(iso: string, timeZone: string = APP_TIME_ZONE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new BankSyncError("provider", `Fecha de Wise inválida: ${iso}`);
  }
  return todayInTimeZone(timeZone, d);
}

export function statementWindows(
  range: DateRange,
  now: Date,
  maxDays: number = STATEMENT_MAX_DAYS,
): StatementWindow[] {
  const start = Date.parse(`${addDays(range.from, -1)}T00:00:00.000Z`);
  let end = Math.min(Date.parse(`${addDays(range.to, 1)}T23:59:59.999Z`), now.getTime());
  if (end < start) end = start;
  const step = maxDays * 86_400_000;
  const out: StatementWindow[] = [];
  let cur = start;
  while (cur <= end) {
    const chunkEnd = Math.min(cur + step - 1, end);
    out.push({
      intervalStart: new Date(cur).toISOString(),
      intervalEnd: new Date(chunkEnd).toISOString(),
    });
    cur = chunkEnd + 1;
  }
  return out;
}

const REFUND_TYPES = new Set(["CARD", "TRANSFER", "DIRECT_DEBIT"]);

export function wiseExternalId(tx: WiseStatementTx, direction: "in" | "out"): string {
  const ref = tx.referenceNumber.trim();
  if (direction === "in" && REFUND_TYPES.has(tx.details.type)) {
    return `${ref}:REFUND:${tx.date}`;
  }
  return ref;
}

function plain(m: { value: number; currency: string }): string {
  return minorToDecimal(decimalToMinor(m.value, m.currency), m.currency);
}

function cardMerchant(tx: WiseStatementTx): string {
  return (
    tx.details.merchant?.name?.trim() || tx.details.description?.trim() || "Compra con tarjeta"
  );
}

export function describeWiseTx(
  tx: WiseStatementTx,
  direction: "in" | "out",
  accountCurrency: string,
): string {
  const d = tx.details;
  const fees = tx.totalFees;
  const fee =
    fees && decimalToMinor(fees.value, fees.currency) > BigInt(0)
      ? `incluye comisión ${plain(fees)} ${fees.currency}`
      : null;
  const fa = tx.exchangeDetails?.forAmount;
  let fx: string | null = null;
  if (fa && fa.currency !== accountCurrency) {
    const rate = tx.exchangeDetails?.rate;
    fx = `${plain(fa)} ${fa.currency}${rate != null ? ` a tipo ${String(rate)}` : ""}`;
  }
  let parts: (string | null | undefined)[];
  switch (d.type) {
    case "CARD": {
      const merchant = cardMerchant(tx);
      parts = [direction === "in" ? `Devolución ${merchant}` : merchant, fx, fee];
      break;
    }
    case "CONVERSION": {
      const src = d.sourceAmount;
      const tgt = d.targetAmount;
      if (src && tgt) {
        parts = [
          `Conversión Wise ${plain(src)} ${src.currency} a ${plain(tgt)} ${tgt.currency}`,
          d.rate != null ? `tipo ${String(d.rate)}` : null,
          fee,
        ];
      } else {
        parts = [`Conversión Wise ${d.description ?? ""}`, fee];
      }
      break;
    }
    case "INCOMING_CROSS_BALANCE":
    case "OUTGOING_CROSS_BALANCE":
      parts = [`Wise ${d.description ?? d.type}`, fee];
      break;
    case "DEPOSIT":
    case "MONEY_ADDED":
      parts = [
        d.senderName ? `Carga de saldo desde ${d.senderName}` : "Carga de saldo",
        d.paymentReference ? `ref ${d.paymentReference}` : null,
        fee,
      ];
      break;
    case "TRANSFER":
      parts = [direction === "out" ? "Transferencia" : "Devolución transferencia", d.description, fee];
      break;
    default:
      parts = [d.description || d.type, fee];
  }
  return normalizeDescription(parts.filter((p): p is string => !!p && p.trim() !== "").join(" - "));
}

export function normalizeStatement(
  txs: WiseStatementTx[],
  accountCurrency: string,
  range: DateRange,
  timeZone: string = APP_TIME_ZONE,
): ExternalMovement[] {
  const out: ExternalMovement[] = [];
  for (const tx of txs) {
    if (tx.amount.currency !== accountCurrency) {
      throw new BankSyncError(
        "provider",
        `El extracto de ${accountCurrency} trae un movimiento en ${tx.amount.currency}`,
      );
    }
    const signed = decimalToMinor(tx.amount.value, accountCurrency);
    if (signed === BigInt(0)) continue;
    const direction = signed < BigInt(0) ? "out" : "in";
    const amountMinor = signed < BigInt(0) ? -signed : signed;
    const date = wiseDate(tx.date, timeZone);
    if (date < range.from || date > range.to) continue;
    const movement: ExternalMovement = {
      externalId: wiseExternalId(tx, direction),
      date,
      amountMinor,
      direction,
      description: describeWiseTx(tx, direction, accountCurrency),
      status: "posted",
      raw: tx,
    };
    const t = tx.details.type;
    if (t === "CARD") {
      const name = tx.details.merchant?.name?.trim();
      if (name) movement.counterparty = { name };
    } else if (t === "DEPOSIT" || t === "MONEY_ADDED") {
      const name = tx.details.senderName?.trim();
      if (name) movement.counterparty = { name };
    }
    out.push(movement);
  }
  return out;
}

const SCRUB_KEYS = new Set([
  "address",
  "dateOfBirth",
  "contactDetails",
  "avatar",
  "bankDetails",
  "senderAccount",
]);

export function scrubForCapture(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubForCapture);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (!SCRUB_KEYS.has(k)) out[k] = scrubForCapture(v);
    }
    return out;
  }
  return value;
}
