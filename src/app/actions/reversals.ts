"use server";

import { revalidatePath } from "next/cache";
import {
  REFUND_FAILURE_MESSAGES,
  linkRefundsInputSchema,
  reversalGroupIdSchema,
  reversalPairInputSchema,
  unlinkRefundsInputSchema,
  type LinkRefundsResult,
  type RefundDialogResult,
} from "@/lib/reversals";
import { transactionIdSchema, type TransactionActionResult } from "@/lib/transactions";
import { requireUser } from "@/server/auth";
import {
  dismissReversalProposal,
  getRefundDialogData,
  linkRefunds,
  undoReversal,
  unlinkRefunds,
} from "@/server/reversals";

function revalidateAll() {
  for (const p of [
    "/movimientos",
    "/movimientos/por-categorizar",
    "/dashboard",
    "/presupuestos",
    "/tickets",
  ]) {
    revalidatePath(p);
  }
}

export async function getRefundDialogAction(expenseId: unknown): Promise<RefundDialogResult> {
  const userId = await requireUser();
  const parsed = transactionIdSchema.safeParse(expenseId);
  if (!parsed.success) return { ok: false, message: "Movimiento inválido." };
  try {
    const data = await getRefundDialogData(userId, parsed.data);
    if (!data) return { ok: false, message: "No encontramos ese gasto." };
    return { ok: true, data };
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos cargar las devoluciones. Intenta de nuevo." };
  }
}

export async function linkRefundsAction(input: unknown): Promise<LinkRefundsResult> {
  const userId = await requireUser();
  const parsed = linkRefundsInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  const { expenseId, incomeIds } = parsed.data;
  try {
    const res = await linkRefunds(userId, expenseId, incomeIds);
    if (!res.ok) return { ok: false, message: REFUND_FAILURE_MESSAGES[res.reason] };
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos vincular la devolución. Intenta de nuevo." };
  }
  revalidateAll();
  return {
    ok: true,
    message: "Devolución vinculada. El gasto cuenta por su neto.",
    incomeIds,
  };
}

export async function unlinkRefundsAction(input: unknown): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsed = unlinkRefundsInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  let n: number;
  try {
    n = await unlinkRefunds(userId, parsed.data.incomeIds);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos quitar la devolución. Intenta de nuevo." };
  }
  if (n === 0) return { ok: false, message: "No encontramos esa devolución." };
  revalidateAll();
  return { ok: true, message: "Devolución quitada. Vuelve a contar como ingreso." };
}

export async function undoReversalAction(groupId: unknown): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsed = reversalGroupIdSchema.safeParse(groupId);
  if (!parsed.success) return { ok: false, message: "Grupo inválido." };
  let n: number;
  try {
    n = await undoReversal(userId, parsed.data);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos deshacer. Intenta de nuevo." };
  }
  if (n === 0) return { ok: false, message: "No encontramos ese grupo." };
  revalidateAll();
  return { ok: true, message: "Vínculo deshecho. Los movimientos vuelven a contar completos." };
}

export async function dismissReversalProposalAction(
  input: unknown,
): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsed = reversalPairInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  let found: boolean;
  try {
    found = await dismissReversalProposal(userId, parsed.data.expenseId, parsed.data.incomeId);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos descartar la propuesta. Intenta de nuevo." };
  }
  if (!found) return { ok: false, message: "No encontramos esos movimientos." };
  revalidatePath("/movimientos/por-categorizar");
  return { ok: true, message: "Propuesta descartada." };
}
