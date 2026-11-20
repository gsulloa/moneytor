// Emparejamiento ticket ↔ movimiento (docs/receipts.md §6). Puro: lo corren la CLI y node --test.
import { daysApart } from "../sync-engine/engine.ts";
import { normalizeDescription } from "../sync-engine/text.ts";
import { implicitRateMicro } from "./fx.ts";
import type { ReceiptPaymentMethod } from "./types.ts";

export const RECEIPT_MATCH_WINDOW_DAYS = 2;
export const RECEIPT_RELINK_LOOKBACK_DAYS = 60;
export const RECEIPT_LINK_ACCOUNT_TYPES: readonly string[] = ["bank", "credit_card"];
export const RECEIPT_FX_BAND_BP = 1500; // ±15 % alrededor de la referencia
export const RECEIPT_FX_CLEAR_GAP_BP = 200; // 2 pp entre el 1.º y el 2.º para desempatar
export const RECEIPT_FX_MIN_UNIQUE = 3; // tickets con candidato FX único para usar la mediana
export const RECEIPT_FX_FALLBACK_RATE_MICRO: Readonly<Record<string, number>> = {
  "EUR>CLP": 1_120_000_000, // 1.120 CLP/€ (observado 1.118–1.121, sep.–oct. 2026)
};
export function fxPairKey(from: string, to: string): string {
  return `${from}>${to}`;
}

export type LinkableReceipt = {
  externalId: string; // clave del ticket en la corrida
  receiptId: string | null; // null = nuevo (aún sin insertar); uuid = reintento
  purchasedOn: string; // YYYY-MM-DD
  totalMinor: number;
  currency: string;
  paymentMethod: ReceiptPaymentMethod;
};
export type LinkCandidate = {
  id: string;
  occurredAt: string; // YYYY-MM-DD
  amountMinor: number;
  note: string | null;
  type: string; // transactions.type
  accountId: string;
  accountName: string;
  accountType: string; // accounts.type
  currency: string; // accounts.currency
  linked: boolean; // ya tiene un ticket enlazado
};
export type ReceiptLinkDecision =
  | { kind: "link"; tx: LinkCandidate; fxRateMicro: number | null }
  | { kind: "pending" }
  | { kind: "review"; candidates: number; shared: boolean }
  | { kind: "cash" };
export type LinkCounts = { link: number; pending: number; review: number; cash: number };

export function isLinkCandidate(r: LinkableReceipt, t: LinkCandidate, bankNoteRe: RegExp): boolean {
  return (
    t.type === "expense" &&
    t.currency === r.currency &&
    RECEIPT_LINK_ACCOUNT_TYPES.includes(t.accountType) &&
    t.amountMinor === r.totalMinor &&
    daysApart(t.occurredAt, r.purchasedOn) <= RECEIPT_MATCH_WINDOW_DAYS &&
    bankNoteRe.test(normalizeDescription(t.note ?? "")) &&
    !t.linked
  );
}

/** Candidato en otra moneda: sin comparar el monto (se valida con el tipo de cambio implícito). */
export function isFxLinkCandidate(
  r: LinkableReceipt,
  t: LinkCandidate,
  bankNoteRe: RegExp,
): boolean {
  return (
    t.type === "expense" &&
    t.currency !== r.currency &&
    RECEIPT_LINK_ACCOUNT_TYPES.includes(t.accountType) &&
    t.amountMinor > 0 &&
    daysApart(t.occurredAt, r.purchasedOn) <= RECEIPT_MATCH_WINDOW_DAYS &&
    bankNoteRe.test(normalizeDescription(t.note ?? "")) &&
    !t.linked
  );
}

function lowerMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
}

type FxCandidate = { tx: LinkCandidate; rate: number };
type Tentative =
  | { kind: "pick"; tx: LinkCandidate; fxRateMicro: number | null }
  | { kind: "pending" }
  | { kind: "review"; candidates: number }
  | { kind: "cash" };

/**
 * Decide el enlace de cada ticket. La clave del resultado es `externalId`. No muta los argumentos.
 * Misma moneda: monto exacto. Otra moneda: tipo de cambio implícito (docs/receipts.md §6).
 */
export function planReceiptLinks(
  receipts: LinkableReceipt[],
  candidates: LinkCandidate[],
  bankNoteRe: RegExp,
): Map<string, ReceiptLinkDecision> {
  // Fase A: candidatos exactos y, solo si no hay ninguno, candidatos en otra moneda.
  const exacts = new Map<string, LinkCandidate[]>();
  const fxs = new Map<string, FxCandidate[]>();
  for (const r of receipts) {
    if (r.paymentMethod === "cash") continue;
    const exact = candidates.filter((t) => isLinkCandidate(r, t, bankNoteRe));
    exacts.set(r.externalId, exact);
    const fx: FxCandidate[] = [];
    if (exact.length === 0) {
      for (const t of candidates) {
        if (!isFxLinkCandidate(r, t, bankNoteRe)) continue;
        const rate = implicitRateMicro({
          txMinor: t.amountMinor,
          txCurrency: t.currency,
          receiptMinor: r.totalMinor,
          receiptCurrency: r.currency,
        });
        if (rate !== null) fx.push({ tx: t, rate });
      }
    }
    fxs.set(r.externalId, fx);
  }

  // Fase B: referencia por par de monedas.
  const uniques = new Map<string, number[]>();
  for (const r of receipts) {
    const fx = fxs.get(r.externalId) ?? [];
    if ((exacts.get(r.externalId) ?? []).length === 0 && fx.length === 1) {
      const key = fxPairKey(r.currency, fx[0].tx.currency);
      const list = uniques.get(key) ?? [];
      list.push(fx[0].rate);
      uniques.set(key, list);
    }
  }
  const fxReference = (pair: string): number | null => {
    const list = uniques.get(pair);
    if (list && list.length >= RECEIPT_FX_MIN_UNIQUE) return lowerMedian(list);
    return RECEIPT_FX_FALLBACK_RATE_MICRO[pair] ?? null;
  };

  // Fase C: decisión tentativa por ticket.
  const tentative = new Map<string, Tentative>();
  for (const r of receipts) {
    if (r.paymentMethod === "cash") {
      tentative.set(r.externalId, { kind: "cash" });
      continue;
    }
    const exact = exacts.get(r.externalId) ?? [];
    const fx = fxs.get(r.externalId) ?? [];
    if (exact.length === 1) {
      tentative.set(r.externalId, { kind: "pick", tx: exact[0], fxRateMicro: null });
    } else if (exact.length > 1) {
      tentative.set(r.externalId, { kind: "review", candidates: exact.length });
    } else if (fx.length === 0) {
      tentative.set(r.externalId, { kind: "pending" });
    } else {
      let noRef = 0;
      const inBand: (FxCandidate & { relBp: number })[] = [];
      for (const c of fx) {
        const ref = fxReference(fxPairKey(r.currency, c.tx.currency));
        if (ref === null) {
          noRef++;
          continue;
        }
        const diff = Math.abs(c.rate - ref);
        if (diff * 10000 <= ref * RECEIPT_FX_BAND_BP) {
          inBand.push({ ...c, relBp: Math.floor((diff * 10000) / ref) });
        }
      }
      if (inBand.length === 0) {
        tentative.set(
          r.externalId,
          noRef > 0 ? { kind: "review", candidates: noRef } : { kind: "pending" },
        );
      } else if (inBand.length === 1) {
        tentative.set(r.externalId, {
          kind: "pick",
          tx: inBand[0].tx,
          fxRateMicro: inBand[0].rate,
        });
      } else {
        inBand.sort((a, b) => a.relBp - b.relBp || (a.tx.id < b.tx.id ? -1 : a.tx.id > b.tx.id ? 1 : 0));
        if (inBand[1].relBp - inBand[0].relBp >= RECEIPT_FX_CLEAR_GAP_BP) {
          tentative.set(r.externalId, {
            kind: "pick",
            tx: inBand[0].tx,
            fxRateMicro: inBand[0].rate,
          });
        } else {
          tentative.set(r.externalId, { kind: "review", candidates: inBand.length });
        }
      }
    }
  }

  // Fase D: un movimiento elegido por varios tickets ⇒ revisión.
  const claims = new Map<string, number>();
  for (const t of tentative.values()) {
    if (t.kind === "pick") claims.set(t.tx.id, (claims.get(t.tx.id) ?? 0) + 1);
  }
  const out = new Map<string, ReceiptLinkDecision>();
  for (const r of receipts) {
    const t = tentative.get(r.externalId) ?? { kind: "pending" as const };
    if (t.kind === "pick") {
      out.set(
        r.externalId,
        (claims.get(t.tx.id) ?? 0) > 1
          ? { kind: "review", candidates: 1, shared: true }
          : { kind: "link", tx: t.tx, fxRateMicro: t.fxRateMicro },
      );
    } else if (t.kind === "review") {
      out.set(r.externalId, { kind: "review", candidates: t.candidates, shared: false });
    } else {
      out.set(r.externalId, t);
    }
  }
  return out;
}

export function linkCounts(decisions: Iterable<ReceiptLinkDecision>): LinkCounts {
  const c: LinkCounts = { link: 0, pending: 0, review: 0, cash: 0 };
  for (const d of decisions) c[d.kind]++;
  return c;
}

// --- Enlace manual desde la web (#125, docs/receipts.md §6) ---

export const RECEIPT_MANUAL_SCAN_LIMIT = 100; // filas máximas que trae el detalle para elegir a mano
export type ManualLinkOption = { tx: LinkCandidate; fxRateMicro: number | null };
export type ManualLinkCheck =
  | { ok: true; fxRateMicro: number | null }
  | { ok: false; reason: "cash" | "not_candidate" };

/** Tasa implícita si el candidato en otra moneda cae en la banda de la referencia de respaldo. */
function fxInBand(
  r: LinkableReceipt,
  t: LinkCandidate,
  bankNoteRe: RegExp,
): { rate: number; ref: number } | null {
  if (!isFxLinkCandidate(r, t, bankNoteRe)) return null;
  const rate = implicitRateMicro({
    txMinor: t.amountMinor,
    txCurrency: t.currency,
    receiptMinor: r.totalMinor,
    receiptCurrency: r.currency,
  });
  const ref = RECEIPT_FX_FALLBACK_RATE_MICRO[fxPairKey(r.currency, t.currency)];
  if (rate === null || ref === undefined) return null;
  return Math.abs(rate - ref) * 10000 <= ref * RECEIPT_FX_BAND_BP ? { rate, ref } : null;
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Candidatos que se ofrecen al elegir a mano: los exactos ganan; si no hay, los FX en banda
 * (ordenados por cercanía a la referencia). Lista todos, sin exigir unicidad. No muta.
 */
export function manualLinkOptions(
  r: LinkableReceipt,
  candidates: LinkCandidate[],
  bankNoteRe: RegExp,
): ManualLinkOption[] {
  if (r.paymentMethod === "cash") return [];
  const exact = candidates
    .filter((t) => isLinkCandidate(r, t, bankNoteRe))
    .sort((a, b) => cmpStr(a.occurredAt, b.occurredAt) || cmpStr(a.id, b.id));
  if (exact.length > 0) return exact.map((tx) => ({ tx, fxRateMicro: null }));
  const fx: { tx: LinkCandidate; rate: number; dist: number }[] = [];
  for (const t of candidates) {
    const b = fxInBand(r, t, bankNoteRe);
    if (b) fx.push({ tx: t, rate: b.rate, dist: Math.abs(b.rate - b.ref) });
  }
  fx.sort((a, b) => a.dist - b.dist || cmpStr(a.tx.id, b.tx.id));
  return fx.map((c) => ({ tx: c.tx, fxRateMicro: c.rate }));
}

/** Valida un único movimiento elegido a mano (no aplica «el exacto gana»). */
export function checkManualLink(
  r: LinkableReceipt,
  tx: LinkCandidate,
  bankNoteRe: RegExp,
): ManualLinkCheck {
  if (r.paymentMethod === "cash") return { ok: false, reason: "cash" };
  if (isLinkCandidate(r, tx, bankNoteRe)) return { ok: true, fxRateMicro: null };
  const b = fxInBand(r, tx, bankNoteRe);
  if (b) return { ok: true, fxRateMicro: b.rate };
  return { ok: false, reason: "not_candidate" };
}
