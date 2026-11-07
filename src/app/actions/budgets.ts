"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  BUDGET_PERIOD_LABELS,
  budgetFieldsSchema,
  budgetIdSchema,
  createBudgetSchema,
  type BudgetActionResult,
  type BudgetFormField,
  type SaveBudgetResult,
} from "@/lib/budgets";
import { isoDateSchema } from "@/lib/transactions";
import { parseMoneyInput } from "@/lib/money";
import { requireUser } from "@/server/auth";
import {
  createBudget,
  deleteBudget,
  updateBudget,
  type BudgetMutationResult,
} from "@/server/budgets";

const GENERIC_ERROR = "No pudimos guardar los cambios. Intenta de nuevo.";
const NOT_FOUND = "No encontramos ese presupuesto.";

type FieldErrors = Partial<Record<BudgetFormField, string>>;

export async function saveBudgetAction(formData: FormData): Promise<SaveBudgetResult> {
  const userId = await requireUser();

  const str = (k: string) => {
    const v = formData.get(k);
    return typeof v === "string" ? v : "";
  };

  const rawId = str("id");
  let id: string | null = null;
  if (rawId !== "") {
    const parsedId = budgetIdSchema.safeParse(rawId);
    if (!parsedId.success) return { ok: false, message: "Presupuesto inválido." };
    id = parsedId.data;
  }

  const values = {
    period: str("period"),
    currency: str("currency"),
    amount: str("amount"),
    categoryId: str("categoryId"),
  };
  const parsed = id
    ? budgetFieldsSchema.safeParse(values)
    : createBudgetSchema.safeParse(values);
  const categoryId = values.categoryId; // validado como uuid por createBudgetSchema al crear

  const fieldErrors: FieldErrors = {};
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors as Partial<
      Record<BudgetFormField, string[]>
    >;
    for (const key of Object.keys(flat) as BudgetFormField[]) {
      const first = flat[key]?.[0];
      if (first) fieldErrors[key] = first;
    }
  }

  let amountMinor = 0;
  if (parsed.success) {
    const money = parseMoneyInput(parsed.data.amount, parsed.data.currency);
    if (!money.ok) fieldErrors.amount = money.error;
    else if (money.minor === 0) fieldErrors.amount = "El monto debe ser mayor que 0.";
    else amountMinor = money.minor;
  }

  if (!parsed.success || Object.keys(fieldErrors).length > 0) {
    return { ok: false, message: "Revisa los campos marcados.", fieldErrors };
  }

  const { period, currency } = parsed.data;
  let res: BudgetMutationResult;
  try {
    if (id) {
      res = await updateBudget(userId, id, { period, amountMinor, currency });
    } else {
      const rawRef = str("referenceDate");
      const referenceDate =
        rawRef !== "" && isoDateSchema.safeParse(rawRef).success ? rawRef : null;
      res = await createBudget(userId, { categoryId, period, amountMinor, currency }, referenceDate);
    }
  } catch (err) {
    console.error(err);
    return { ok: false, message: GENERIC_ERROR };
  }

  if (!res.ok) {
    switch (res.error) {
      case "duplicate": {
        const message = `Ya tienes un presupuesto ${BUDGET_PERIOD_LABELS[period].toLowerCase()} en ${currency} para esta categoría.`;
        return { ok: false, message, fieldErrors: { period: message } };
      }
      case "category_invalid": {
        const message = "Elige una categoría de gasto válida.";
        return { ok: false, message, fieldErrors: { categoryId: message } };
      }
      case "category_not_expense": {
        const message = "Solo puedes crear presupuestos para categorías de gasto.";
        return { ok: false, message, fieldErrors: { categoryId: message } };
      }
      case "category_archived": {
        const message =
          "La categoría está archivada. Restáurala en Categorías para presupuestarla.";
        return { ok: false, message, fieldErrors: { categoryId: message } };
      }
      case "not_found":
        return { ok: false, message: NOT_FOUND };
    }
  }

  revalidatePath("/presupuestos");
  return { ok: true, message: id ? "Presupuesto actualizado." : "Presupuesto creado." };
}

export async function deleteBudgetAction(id: string): Promise<BudgetActionResult> {
  const userId = await requireUser();
  const parsedId = budgetIdSchema.safeParse(id);
  if (!parsedId.success) return { ok: false, message: "Presupuesto inválido." };
  let res: BudgetMutationResult;
  try {
    res = await deleteBudget(userId, parsedId.data);
  } catch (err) {
    console.error(err);
    return { ok: false, message: GENERIC_ERROR };
  }
  if (!res.ok) return { ok: false, message: NOT_FOUND };
  revalidatePath("/presupuestos");
  return { ok: true, message: "Presupuesto eliminado." };
}
