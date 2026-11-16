// #89: convertir ingreso/gasto en transferencia. Lógica pura (node --test); imports relativos con .ts.
import { z } from "zod";
import { daysAfter } from "./reversals.ts";
import { DEFAULT_FX_BANDS, formatRate, impliedRate } from "./sync-engine/fx.ts";
import type { FxBands } from "./sync-engine/fx.ts";
import { MATCH_WINDOW_DAYS } from "./sync-engine/engine.ts";
import { isoDateSchema, transactionIdSchema, transferGroupIdSchema } from "./transactions.ts";
import type { EntryType, TransferDirectionValue } from "./transactions.ts";

export const CONVERSION_MATCH_DAYS = MATCH_WINDOW_DAYS;
export const CONVERSION_SUGGESTIONS_LIMIT = 30;
export const CONVERSION_SEARCH_PAGE_SIZE = 20;
export const CONVERSION_SEARCH_Q_MAX = 100;

export function conversionDirection(type: EntryType): TransferDirectionValue {
  return type === "expense" ? "out" : "in";
}

export function revertedType(direction: TransferDirectionValue): EntryType {
  return direction === "out" ? "expense" : "income";
}

export function oppositeEntryType(type: EntryType): EntryType {
  return type === "expense" ? "income" : "expense";
}

export type ConversionCandidate = {
  id: string;
  type: EntryType;
  accountId: string;
  accountName: string;
  accountArchived: boolean;
  currency: string;
  amountMinor: number;
  occurredAt: string;
  note: string | null;
  categoryName: string | null;
};
export type ConversionSourceRef = { amountMinor: number; currency: string; occurredAt: string };
export type AnnotatedCandidate = ConversionCandidate & {
  match: "exact" | "fx"; // exact = misma moneda y mismo monto
  rate: { text: string; inBand: boolean } | null; // solo fx y si hay banda para el par
  daysApart: number; // |daysAfter(source, cand)|
};

export function annotateCandidate(
  source: ConversionSourceRef,
  cand: ConversionCandidate,
  bands: FxBands = DEFAULT_FX_BANDS,
): AnnotatedCandidate | null {
  const daysApart = Math.abs(daysAfter(source.occurredAt, cand.occurredAt));
  if (cand.currency === source.currency) {
    if (cand.amountMinor !== source.amountMinor) return null;
    return { ...cand, match: "exact", rate: null, daysApart };
  }
  const r = impliedRate(
    bands,
    { amountMinor: source.amountMinor, currency: source.currency },
    { amountMinor: cand.amountMinor, currency: cand.currency },
  );
  return {
    ...cand,
    match: "fx",
    rate: r ? { text: formatRate(r), inBand: r.inBand } : null,
    daysApart,
  };
}

export function rankConversionCandidates(
  source: ConversionSourceRef,
  cands: ConversionCandidate[],
  bands: FxBands = DEFAULT_FX_BANDS,
): AnnotatedCandidate[] {
  const out: AnnotatedCandidate[] = [];
  for (const c of cands) {
    const a = annotateCandidate(source, c, bands);
    if (a) out.push(a);
  }
  return out.sort((a, b) => {
    if (a.match !== b.match) return a.match === "exact" ? -1 : 1;
    if (a.match === "fx") {
      const ai = a.rate?.inBand === true ? 0 : 1;
      const bi = b.rate?.inBand === true ? 0 : 1;
      if (ai !== bi) return ai - bi;
    }
    if (a.daysApart !== b.daysApart) return a.daysApart - b.daysApart;
    if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export type ConversionFailureReason =
  | "not_found"
  | "not_entry"
  | "reversed"
  | "same_type"
  | "same_account"
  | "account_invalid"
  | "account_archived"
  | "currency_changed"
  | "amount_mismatch"
  | "conflict";
export type ConversionRow = {
  id: string;
  type: "income" | "expense" | "transfer";
  accountId: string;
  accountCurrency: string;
  amountMinor: number;
  transferGroupId: string | null;
  reversalGroupId: string | null;
};
export type ConversionAccount = { id: string; currency: string; archived: boolean };

const isLoose = (r: ConversionRow) => r.type !== "transfer" && r.transferGroupId === null;

/** Espejo del WHERE de `convertPairSql` (src/server/transfer-conversions.ts); sirve para el mensaje de error. */
export function diagnosePairConversion(
  source?: ConversionRow,
  counterpart?: ConversionRow,
): ConversionFailureReason {
  if (!source || !counterpart) return "not_found";
  if (!isLoose(source) || !isLoose(counterpart)) return "not_entry";
  if (source.reversalGroupId !== null || counterpart.reversalGroupId !== null) return "reversed";
  if (source.type === counterpart.type) return "same_type";
  if (source.accountId === counterpart.accountId) return "same_account";
  if (
    source.accountCurrency === counterpart.accountCurrency &&
    source.amountMinor !== counterpart.amountMinor
  ) {
    return "amount_mismatch";
  }
  return "conflict";
}

/** Espejo del WHERE de `convertCreateSql`. */
export function diagnoseCreateConversion(
  source: ConversionRow | undefined,
  target: ConversionAccount | undefined,
  input: { accountId: string; currency: string; amountMinor: number },
): ConversionFailureReason {
  if (!source) return "not_found";
  if (!isLoose(source)) return "not_entry";
  if (source.reversalGroupId !== null) return "reversed";
  if (!target) return "account_invalid";
  if (target.id === source.accountId) return "same_account";
  if (target.archived) return "account_archived";
  if (target.currency !== input.currency) return "currency_changed";
  if (source.accountCurrency === target.currency && source.amountMinor !== input.amountMinor) {
    return "amount_mismatch";
  }
  return "conflict";
}

export const CONVERSION_FAILURE_MESSAGES: Record<ConversionFailureReason, string> = {
  not_found: "No encontramos ese movimiento.",
  not_entry: "Solo se puede convertir un ingreso o gasto suelto (no una transferencia).",
  reversed:
    "Este movimiento está vinculado como reverso o devolución. Quita el vínculo antes de convertirlo en transferencia.",
  same_type: "La otra pata debe ser del tipo opuesto (un gasto se empareja con un ingreso).",
  same_account: "La otra pata debe estar en otra cuenta.",
  account_invalid: "Cuenta inválida.",
  account_archived: "La cuenta está archivada. Elige otra.",
  currency_changed: "La moneda de una cuenta cambió. Vuelve a intentarlo.",
  amount_mismatch: "Con la misma moneda, los dos montos deben ser iguales.",
  conflict: "Los datos cambiaron mientras guardabas. Intenta de nuevo.",
};

export const conversionSearchSchema = z.strictObject({
  accountId: z.uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().trim().max(CONVERSION_SEARCH_Q_MAX).optional(),
  cursor: z.string().max(80).optional(), // se decodifica con decodeCursor; inválido => primera página
});
export type ConversionSearch = z.infer<typeof conversionSearchSchema>;

export const conversionCandidatesInputSchema = z.strictObject({
  sourceId: transactionIdSchema,
  search: conversionSearchSchema.optional(), // ausente => sugeridos ±3 días
});

export const convertToTransferInputSchema = z
  .discriminatedUnion("mode", [
    z.strictObject({
      mode: z.literal("pair"),
      sourceId: transactionIdSchema,
      counterpartId: transactionIdSchema,
    }),
    z.strictObject({
      mode: z.literal("create"),
      sourceId: transactionIdSchema,
      accountId: z.uuid({ error: "Elige una cuenta." }),
      amount: z.string().trim().max(30, { error: "Monto inválido." }),
      occurredAt: isoDateSchema,
    }),
  ])
  .refine((d) => d.mode !== "pair" || d.sourceId !== d.counterpartId, {
    error: "Elige otro movimiento.",
  });
export const revertConversionInputSchema = transferGroupIdSchema;

export type ConversionCandidatesResult =
  | { ok: true; candidates: AnnotatedCandidate[]; nextCursor: string | null }
  | { ok: false; message: string };
export type ConvertToTransferResult =
  | { ok: true; message: string; groupId: string }
  | { ok: false; message: string };
