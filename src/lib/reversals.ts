// #110: reversos y devoluciones. Lógica pura (la corre `node --test`); imports relativos con `.ts`.
import { z } from "zod";
import type { TransactionTypeValue } from "./transactions.ts";

export const REFUND_MAX_DAYS = 60; // vincular a mano: devolución en [gasto, gasto+60]
export const REVERSAL_PROPOSAL_MAX_DAYS = 7; // propuestas: [gasto, gasto+7], montos iguales
export const REFUND_CANDIDATES_LIMIT = 30;
export const REFUND_LINK_MAX_IDS = 20;
export const REVERSAL_PROPOSAL_EDGES_LIMIT = 500;
export const REVERSAL_PROPOSALS_SHOWN = 10;

/** Días de `from` a `to` ("YYYY-MM-DD"), con signo (negativo si `to` es anterior). */
export function daysAfter(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** La devolución cae en la ventana del gasto: 0 ≤ daysAfter(expense, income) ≤ maxDays. */
export function inRefundWindow(expenseDate: string, incomeDate: string, maxDays: number): boolean {
  const d = daysAfter(expenseDate, incomeDate);
  return d >= 0 && d <= maxDays;
}

export type ReversalRow = {
  id: string;
  type: TransactionTypeValue;
  accountId: string;
  amountMinor: number;
  occurredAt: string;
  transferGroupId: string | null;
  reversalGroupId: string | null;
};
export type RefundLinkFailure =
  | "not_found"
  | "not_expense"
  | "not_income"
  | "different_account"
  | "before_expense"
  | "too_late"
  | "already_linked"
  | "exceeds_expense"
  | "conflict";

/** Espejo del WHERE de `linkRefundsSql` (src/server/reversals.ts); sirve para el mensaje de error. */
export function validateRefundLink(
  expense: ReversalRow | undefined,
  incomes: (ReversalRow | undefined)[],
  alreadyRefundedMinor: number,
):
  | { ok: true; refundedMinor: number; netMinor: number }
  | { ok: false; reason: RefundLinkFailure } {
  if (!expense || incomes.length === 0 || incomes.some((i) => i === undefined)) {
    return { ok: false, reason: "not_found" };
  }
  const inc = incomes as ReversalRow[];
  if (expense.type !== "expense" || expense.transferGroupId !== null) {
    return { ok: false, reason: "not_expense" };
  }
  if (inc.some((i) => i.type !== "income" || i.transferGroupId !== null || i.id === expense.id)) {
    return { ok: false, reason: "not_income" };
  }
  if (inc.some((i) => i.accountId !== expense.accountId)) {
    return { ok: false, reason: "different_account" };
  }
  if (inc.some((i) => daysAfter(expense.occurredAt, i.occurredAt) < 0)) {
    return { ok: false, reason: "before_expense" };
  }
  if (inc.some((i) => daysAfter(expense.occurredAt, i.occurredAt) > REFUND_MAX_DAYS)) {
    return { ok: false, reason: "too_late" };
  }
  if (inc.some((i) => i.reversalGroupId !== null)) {
    return { ok: false, reason: "already_linked" };
  }
  let refunded = BigInt(alreadyRefundedMinor);
  for (const i of inc) refunded += BigInt(i.amountMinor);
  if (refunded > BigInt(expense.amountMinor)) return { ok: false, reason: "exceeds_expense" };
  return {
    ok: true,
    refundedMinor: Number(refunded),
    netMinor: Number(BigInt(expense.amountMinor) - refunded),
  };
}

export const REFUND_FAILURE_MESSAGES: Record<RefundLinkFailure, string> = {
  not_found: "No encontramos esos movimientos.",
  not_expense: "Solo se pueden vincular devoluciones a un gasto.",
  not_income: "Las devoluciones deben ser ingresos (no transferencias).",
  different_account: "La devolución debe ser de la misma cuenta que el gasto.",
  before_expense: "La devolución no puede ser anterior al gasto.",
  too_late: "La devolución debe llegar a 60 días o menos del gasto.",
  already_linked: "Uno de los ingresos ya es devolución de otro gasto.",
  exceeds_expense: "Las devoluciones suman más que el gasto.",
  conflict: "Los datos cambiaron mientras guardabas. Intenta de nuevo.",
};

// Espejos del cómputo SQL: deben coincidir con src/db/reversal-sql.ts y con el CASE de saldo de
// listAccountsQuery (src/server/accounts.ts).
export type LedgerRow = {
  id: string;
  type: TransactionTypeValue;
  transferDirection: "out" | "in" | null;
  amountMinor: number;
  occurredAt: string;
  categoryId: string | null;
  reversalGroupId: string | null;
  duplicateOf?: string | null;
};

/** Σ devoluciones (income) por grupo, sin filtrar por fecha. */
export function refundedByGroup(rows: LedgerRow[]): Map<string, bigint> {
  const m = new Map<string, bigint>();
  for (const r of rows) {
    if (r.type === "income" && r.reversalGroupId !== null) {
      m.set(r.reversalGroupId, (m.get(r.reversalGroupId) ?? BigInt(0)) + BigInt(r.amountMinor));
    }
  }
  return m;
}

/** Espejo de countedMinorSql: sin grupo → amount; income con grupo → 0; expense con grupo → amount − Σ; transfer → 0. */
export function countedMinor(row: LedgerRow, refunded: Map<string, bigint>): bigint {
  if (row.duplicateOf) return BigInt(0);
  if (row.type === "transfer") return BigInt(0);
  if (row.reversalGroupId === null) return BigInt(row.amountMinor);
  if (row.type === "income") return BigInt(0);
  return BigInt(row.amountMinor) - (refunded.get(row.reversalGroupId) ?? BigInt(0));
}

/** Delta de saldo (espejo del CASE de listAccountsQuery). Ignora reversal_group_id a propósito; excluye duplicados (#118). */
export function balanceDelta(row: LedgerRow): bigint {
  if (row.duplicateOf) return BigInt(0);
  const a = BigInt(row.amountMinor);
  if (row.type === "income") return a;
  if (row.type === "expense") return -a;
  if (row.type === "transfer" && row.transferDirection === "in") return a;
  if (row.type === "transfer" && row.transferDirection === "out") return -a;
  return BigInt(0);
}

/** Arista candidata (gasto, ingreso del mismo monto) que devuelve reversalProposalsSql. */
export type ReversalEdge = {
  expenseId: string;
  incomeId: string;
  accountId: string;
  accountName: string;
  currency: string;
  amountMinor: number;
  expenseDate: string;
  incomeDate: string;
  expenseNote: string | null;
  incomeNote: string | null;
};
export type ReversalProposal = ReversalEdge;

/**
 * 1 a 1 voraz y determinista. Descarta las aristas fuera de la ventana de propuestas (defensa) y
 * ordena por (daysAfter asc, expenseDate desc, expenseId asc, incomeId asc). Devuelve los pares
 * ordenados por (expenseDate desc, expenseId asc).
 */
export function matchReversalPairs(edges: ReversalEdge[]): ReversalProposal[] {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = edges
    .filter((e) => inRefundWindow(e.expenseDate, e.incomeDate, REVERSAL_PROPOSAL_MAX_DAYS))
    .sort(
      (a, b) =>
        daysAfter(a.expenseDate, a.incomeDate) - daysAfter(b.expenseDate, b.incomeDate) ||
        cmp(b.expenseDate, a.expenseDate) ||
        cmp(a.expenseId, b.expenseId) ||
        cmp(a.incomeId, b.incomeId),
    );
  const usedExpenses = new Set<string>();
  const usedIncomes = new Set<string>();
  const out: ReversalProposal[] = [];
  for (const e of sorted) {
    if (usedExpenses.has(e.expenseId) || usedIncomes.has(e.incomeId)) continue;
    usedExpenses.add(e.expenseId);
    usedIncomes.add(e.incomeId);
    out.push(e);
  }
  return out.sort((a, b) => cmp(b.expenseDate, a.expenseDate) || cmp(a.expenseId, b.expenseId));
}

export type ReversalInfo = {
  groupId: string;
  role: "expense" | "refund";
  expenseId: string | null; // refund: el gasto del grupo (null = huérfana)
  expenseOccurredAt: string | null;
  expenseAmountMinor: number | null;
  refundedMinor: number; // Σ devoluciones del grupo
  netMinor: number | null; // expenseAmountMinor − refundedMinor (null si no hay gasto)
  full: boolean; // netMinor === 0 (reverso total)
};

export function buildReversalInfo(r: {
  id: string;
  type: TransactionTypeValue;
  amountMinor: number;
  occurredAt: string;
  reversalGroupId: string | null;
  refundedMinor: number;
  rxId: string | null;
  rxAmountMinor: number | null;
  rxOccurredAt: string | null;
}): ReversalInfo | null {
  if (r.reversalGroupId === null || r.type === "transfer") return null;
  const isExpense = r.type === "expense";
  const expenseId = isExpense ? r.id : r.rxId;
  const expenseAmountMinor = isExpense ? r.amountMinor : r.rxAmountMinor;
  const expenseOccurredAt = isExpense ? r.occurredAt : r.rxOccurredAt;
  const netMinor = expenseAmountMinor === null ? null : expenseAmountMinor - r.refundedMinor;
  return {
    groupId: r.reversalGroupId,
    role: isExpense ? "expense" : "refund",
    expenseId,
    expenseOccurredAt,
    expenseAmountMinor,
    refundedMinor: r.refundedMinor,
    netMinor,
    full: netMinor === 0,
  };
}

export function reversalBadge(info: ReversalInfo | null): "Reverso" | "Devolución" | null {
  if (!info) return null;
  if (info.full) return "Reverso";
  if (info.role === "refund") return "Devolución";
  return null;
}

export const linkRefundsInputSchema = z.strictObject({
  expenseId: z.uuid(),
  incomeIds: z
    .array(z.uuid())
    .min(1)
    .max(REFUND_LINK_MAX_IDS)
    .refine((ids) => new Set(ids).size === ids.length, { error: "Selección repetida." }),
});
export const unlinkRefundsInputSchema = z.strictObject({
  incomeIds: z
    .array(z.uuid())
    .min(1)
    .max(REFUND_LINK_MAX_IDS)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const reversalPairInputSchema = z.strictObject({ expenseId: z.uuid(), incomeId: z.uuid() });
export const reversalGroupIdSchema = z.uuid({ error: "Grupo inválido." });

export type RefundCandidate = {
  id: string;
  amountMinor: number;
  occurredAt: string;
  note: string | null;
  categoryName: string | null;
};
export type RefundDialogData = {
  expense: {
    id: string;
    amountMinor: number;
    currency: string;
    occurredAt: string;
    accountName: string;
    note: string | null;
    groupId: string | null;
    refundedMinor: number;
  };
  linked: RefundCandidate[];
  candidates: RefundCandidate[];
};
export type RefundDialogResult = { ok: true; data: RefundDialogData } | { ok: false; message: string };
export type LinkRefundsResult =
  | { ok: true; message: string; incomeIds: string[] }
  | { ok: false; message: string };
