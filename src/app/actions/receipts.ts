"use server";

import { revalidatePath } from "next/cache";
import {
  RECEIPT_LINK_FAILURE_MESSAGES,
  linkReceiptInputSchema,
  unlinkReceiptInputSchema,
  type ReceiptLinkActionResult,
} from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import {
  linkReceiptToTransaction,
  unlinkReceipt,
  type ReceiptLinkMutationResult,
} from "@/server/receipts";

const GENERIC_ERROR = "No pudimos guardar el cambio. Intenta de nuevo.";

function finish(
  res: ReceiptLinkMutationResult,
  receiptId: string,
  message: string,
): ReceiptLinkActionResult {
  if (!res.ok) return { ok: false, message: RECEIPT_LINK_FAILURE_MESSAGES[res.reason] };
  for (const p of [
    "/tickets",
    `/tickets/${receiptId}`,
    "/movimientos",
    "/presupuestos",
    "/dashboard",
  ]) {
    revalidatePath(p);
  }
  return { ok: true, message };
}

export async function linkReceiptAction(input: unknown): Promise<ReceiptLinkActionResult> {
  try {
    const userId = await requireUser();
    const parsed = linkReceiptInputSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos." };
    }
    const { receiptId, transactionId } = parsed.data;
    return finish(
      await linkReceiptToTransaction(userId, receiptId, transactionId),
      receiptId,
      "Ticket enlazado. receipts-sync no lo cambiará.",
    );
  } catch (e) {
    console.error(e);
    return { ok: false, message: GENERIC_ERROR };
  }
}

export async function unlinkReceiptAction(input: unknown): Promise<ReceiptLinkActionResult> {
  try {
    const userId = await requireUser();
    const parsed = unlinkReceiptInputSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos." };
    }
    const { receiptId } = parsed.data;
    return finish(
      await unlinkReceipt(userId, receiptId),
      receiptId,
      "Ticket desenlazado. Si tiene un único candidato, la próxima corrida de receipts-sync puede volver a enlazarlo.",
    );
  } catch (e) {
    console.error(e);
    return { ok: false, message: GENERIC_ERROR };
  }
}
