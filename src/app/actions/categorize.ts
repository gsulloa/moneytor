"use server";

import { revalidatePath } from "next/cache";
import {
  acceptSuggestionsInputSchema,
  categorizeInputSchema,
  undoCategorizeInputSchema,
  type AcceptSuggestionsActionResult,
  type CategorizeActionResult,
} from "@/lib/categorize-inbox";
import type { TransactionActionResult } from "@/lib/transactions";
import { requireUser } from "@/server/auth";
import {
  acceptHighConfidenceSuggestions,
  categorizeTransactions,
  undoCategorize,
} from "@/server/categorize-inbox";

function revalidateAll() {
  revalidatePath("/movimientos/por-categorizar");
  revalidatePath("/movimientos");
  revalidatePath("/dashboard");
  revalidatePath("/presupuestos");
}

export async function categorizeTransactionsAction(input: unknown): Promise<CategorizeActionResult> {
  const userId = await requireUser();
  const parsed = categorizeInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  const { transactionIds: ids, categoryId } = parsed.data;
  let undo;
  try {
    undo = await categorizeTransactions(userId, ids, categoryId);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos categorizar. Intenta de nuevo." };
  }
  if (undo.length === 0) {
    return {
      ok: false,
      message:
        "No pudimos categorizar: la categoría no existe, está archivada o no corresponde al tipo del movimiento.",
    };
  }
  revalidateAll();
  const message =
    undo.length === ids.length
      ? undo.length === 1
        ? "1 movimiento categorizado."
        : `${undo.length} movimientos categorizados.`
      : `Se categorizaron ${undo.length} de ${ids.length}; el resto ya no estaba disponible.`;
  return { ok: true, message, categoryId, undo };
}

export async function undoCategorizeAction(input: unknown): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsed = undoCategorizeInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  let restored: number;
  try {
    restored = await undoCategorize(userId, parsed.data.categoryId, parsed.data.items);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos deshacer. Intenta de nuevo." };
  }
  if (restored === 0) {
    return { ok: false, message: "No se pudo deshacer: los movimientos cambiaron." };
  }
  revalidateAll();
  return { ok: true, message: "Cambio deshecho." };
}

export async function acceptSuggestionsAction(input: unknown): Promise<AcceptSuggestionsActionResult> {
  const userId = await requireUser();
  const parsed = acceptSuggestionsInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  const ids = parsed.data.transactionIds;
  let groups;
  try {
    groups = await acceptHighConfidenceSuggestions(userId, ids);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos aceptar las propuestas. Intenta de nuevo." };
  }
  const total = groups.reduce((acc, g) => acc + g.undo.length, 0);
  if (total === 0) {
    return { ok: false, message: "No había propuestas de confianza alta disponibles." };
  }
  revalidateAll();
  const message =
    total === ids.length
      ? total === 1
        ? "1 movimiento categorizado."
        : `${total} movimientos categorizados.`
      : `Se categorizaron ${total} de ${ids.length}; el resto ya no estaba disponible.`;
  return { ok: true, message, groups };
}
