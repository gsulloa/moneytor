"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseMoneyInput } from "@/lib/money";
import {
  ENTRY_TYPES,
  ENTRY_TYPE_LABELS,
  TRANSACTION_NOTE_MAX,
  isoDateSchema,
  transactionIdSchema,
  type EntryType,
  type SaveTransactionResult,
  type TransactionActionResult,
  type TransactionFormField,
  type TransactionInput,
} from "@/lib/transactions";
import { requireUser } from "@/server/auth";
import {
  createTransaction,
  deleteTransaction,
  getAccountCurrency,
  updateTransaction,
  type TransactionFailureReason,
} from "@/server/transactions";

const formSchema = z.object({
  type: z.enum(ENTRY_TYPES, { error: "Elige gasto o ingreso." }),
  accountId: z.uuid({ error: "Elige una cuenta." }),
  categoryId: z.uuid({ error: "Elige una categoría." }),
  amount: z
    .string({ error: "Ingresa un monto." })
    .trim()
    .min(1, { error: "Ingresa un monto." })
    .max(30, { error: "Monto inválido." }),
  occurredAt: isoDateSchema,
  note: z
    .string()
    .trim()
    .max(TRANSACTION_NOTE_MAX, { error: `Máximo ${TRANSACTION_NOTE_MAX} caracteres.` }),
});

const FIELDS = ["type", "accountId", "categoryId", "amount", "occurredAt", "note"] as const;
const NOT_FOUND = "No encontramos ese movimiento.";
const SAVE_ERROR = "No pudimos guardar el movimiento. Intenta de nuevo.";

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

function fieldError(field: TransactionFormField, message: string): SaveTransactionResult {
  return { ok: false, message: "Revisa los campos marcados.", fieldErrors: { [field]: message } };
}

function failureToResult(
  reason: TransactionFailureReason,
  type: EntryType,
): SaveTransactionResult {
  switch (reason) {
    case "not_found":
      return { ok: false, message: NOT_FOUND };
    case "reversal_locked":
      return {
        ok: false,
        message:
          "Este movimiento tiene una devolución vinculada: quítala para cambiar la cuenta, el tipo, el monto o la fecha.",
      };
    case "account_invalid":
      return fieldError("accountId", "Cuenta inválida.");
    case "account_archived":
      return fieldError("accountId", "La cuenta está archivada. Elige otra.");
    case "currency_changed":
      return fieldError(
        "accountId",
        "La moneda de la cuenta cambió. Revisa el monto y vuelve a guardar.",
      );
    case "category_invalid":
      return fieldError("categoryId", "Categoría inválida.");
    case "category_archived":
      return fieldError("categoryId", "La categoría está archivada. Elige otra.");
    case "category_kind_mismatch":
      return fieldError(
        "categoryId",
        `La categoría no es de ${ENTRY_TYPE_LABELS[type].toLowerCase()}.`,
      );
    case "conflict":
      return {
        ok: false,
        message: "Los datos cambiaron mientras guardabas. Intenta de nuevo.",
      };
  }
}

export async function saveTransactionAction(formData: FormData): Promise<SaveTransactionResult> {
  const userId = await requireUser();

  const rawId = str(formData, "id");
  let id: string | null = null;
  if (rawId !== "") {
    const parsedId = transactionIdSchema.safeParse(rawId);
    if (!parsedId.success) return { ok: false, message: "Movimiento inválido." };
    id = parsedId.data;
  }

  const parsed = formSchema.safeParse({
    type: str(formData, "type"),
    accountId: str(formData, "accountId"),
    categoryId: str(formData, "categoryId"),
    amount: str(formData, "amount"),
    occurredAt: str(formData, "occurredAt"),
    note: str(formData, "note"),
  });
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>;
    const fieldErrors: Partial<Record<TransactionFormField, string>> = {};
    for (const key of FIELDS) {
      const first = flat[key]?.[0];
      if (first) fieldErrors[key] = first;
    }
    return { ok: false, message: "Revisa los campos marcados.", fieldErrors };
  }
  const data = parsed.data;

  const currency = await getAccountCurrency(userId, data.accountId);
  if (!currency) return fieldError("accountId", "Cuenta inválida.");

  const money = parseMoneyInput(data.amount, currency);
  if (!money.ok) return fieldError("amount", money.error);
  if (money.minor === 0) return fieldError("amount", "El monto debe ser mayor a 0.");

  const input: TransactionInput = {
    type: data.type,
    accountId: data.accountId,
    categoryId: data.categoryId,
    amountMinor: money.minor,
    occurredAt: data.occurredAt,
    note: data.note === "" ? null : data.note,
    currency,
  };

  let res;
  try {
    res = id
      ? await updateTransaction(userId, id, input)
      : await createTransaction(userId, input);
  } catch (err) {
    console.error(err);
    return { ok: false, message: SAVE_ERROR };
  }
  if (!res.ok) return failureToResult(res.reason, data.type);

  revalidatePath("/movimientos");
  revalidatePath("/cuentas");
  revalidatePath("/dashboard");
  return { ok: true, message: id ? "Movimiento actualizado." : "Movimiento registrado." };
}

export async function deleteTransactionAction(id: string): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsedId = transactionIdSchema.safeParse(id);
  if (!parsedId.success) return { ok: false, message: "Movimiento inválido." };

  let res;
  try {
    res = await deleteTransaction(userId, parsedId.data);
  } catch (err) {
    console.error(err);
    return { ok: false, message: "No pudimos eliminar el movimiento. Intenta de nuevo." };
  }
  if (!res.ok) {
    if (res.reason === "reversal_locked") {
      return {
        ok: false,
        message: "Este movimiento tiene una devolución vinculada: quítala antes de eliminarlo.",
      };
    }
    return { ok: false, message: NOT_FOUND };
  }

  revalidatePath("/movimientos");
  revalidatePath("/cuentas");
  revalidatePath("/dashboard");
  return { ok: true, message: "Movimiento eliminado." };
}
