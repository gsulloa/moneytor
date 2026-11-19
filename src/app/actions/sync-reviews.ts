"use server";

import { revalidatePath } from "next/cache";
import { parseMoneyInput } from "@/lib/money";
import {
  REVIEW_FAILURE_MESSAGES,
  resolveReviewInputSchema,
  type ResolveReviewResult,
  type ReviewFailureReason,
} from "@/lib/sync-reviews";
import { requireUser } from "@/server/auth";
import {
  dismissReview,
  getOpenReview,
  resolveReviewAsEntry,
  resolveReviewAsTransfer,
  resolveReviewWithCandidate,
  type ReviewMutationResult,
} from "@/server/sync-reviews";
import { getAccountCurrencies } from "@/server/transfers";

const fail = (reason: ReviewFailureReason): ResolveReviewResult => ({
  ok: false,
  message: REVIEW_FAILURE_MESSAGES[reason],
});

function revalidateAll() {
  for (const p of [
    "/movimientos/por-revisar",
    "/movimientos",
    "/movimientos/por-categorizar",
    "/cuentas",
    "/dashboard",
    "/presupuestos",
    "/tickets",
  ]) {
    revalidatePath(p);
  }
}

function finish(res: ReviewMutationResult, message: string): ResolveReviewResult {
  if (!res.ok) return fail(res.reason);
  revalidateAll();
  return { ok: true, message };
}

export async function resolveReviewAction(input: unknown): Promise<ResolveReviewResult> {
  try {
    const userId = await requireUser();
    const parsed = resolveReviewInputSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos." };
    }
    const data = parsed.data;
    switch (data.action) {
      case "transfer_candidate":
        return finish(
          await resolveReviewWithCandidate(userId, data.reviewId, data.candidateId),
          "Convertido en transferencia. bank-sync la enlazará en la próxima corrida.",
        );
      case "transfer_account": {
        const [review, currencies] = await Promise.all([
          getOpenReview(userId, data.reviewId),
          getAccountCurrencies(userId, [data.accountId]),
        ]);
        if (!review) return fail("review_not_found");
        const targetCurrency = currencies.get(data.accountId);
        if (!targetCurrency) return fail("account_invalid");
        let amountMinor = review.amountMinor;
        if (targetCurrency !== review.currency) {
          if (!data.amount) return fail("amount_required");
          const parsedAmount = parseMoneyInput(data.amount, targetCurrency);
          if (!parsedAmount.ok) return { ok: false, message: parsedAmount.error };
          if (parsedAmount.minor <= 0) {
            return { ok: false, message: "El monto debe ser mayor a 0." };
          }
          amountMinor = parsedAmount.minor;
        }
        return finish(
          await resolveReviewAsTransfer(userId, review, {
            accountId: data.accountId,
            currency: targetCurrency,
            amountMinor,
          }),
          "Transferencia creada. bank-sync la enlazará en la próxima corrida.",
        );
      }
      case "entry":
        return finish(
          await resolveReviewAsEntry(userId, data.reviewId, data.categoryId),
          "Movimiento creado. bank-sync lo enlazará en la próxima corrida.",
        );
      case "dismiss":
        return finish(await dismissReview(userId, data.reviewId, data.note), "Descartado.");
    }
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos resolver la revisión. Intenta de nuevo." };
  }
}
