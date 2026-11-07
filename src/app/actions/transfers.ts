"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseMoneyInput } from "@/lib/money";
import {
  TRANSACTION_NOTE_MAX,
  isoDateSchema,
  transferGroupIdSchema,
  type SaveTransferResult,
  type TransactionActionResult,
  type TransferFormField,
  type TransferInput,
} from "@/lib/transactions";
import { requireUser } from "@/server/auth";
import {
  createTransfer,
  deleteTransfer,
  getAccountCurrencies,
  updateTransfer,
  type TransferFailureReason,
} from "@/server/transfers";

const formSchema = z
  .object({
    fromAccountId: z.uuid({ error: "Elige la cuenta de origen." }),
    toAccountId: z.uuid({ error: "Elige la cuenta de destino." }),
    amount: z
      .string({ error: "Ingresa un monto." })
      .trim()
      .min(1, { error: "Ingresa un monto." })
      .max(30, { error: "Monto inválido." }),
    amountIn: z.string().trim().max(30, { error: "Monto inválido." }),
    occurredAt: isoDateSchema,
    note: z
      .string()
      .trim()
      .max(TRANSACTION_NOTE_MAX, { error: `Máximo ${TRANSACTION_NOTE_MAX} caracteres.` }),
  })
  .refine((d) => d.fromAccountId !== d.toAccountId, {
    path: ["toAccountId"],
    error: "Elige una cuenta distinta a la de origen.",
  });

const FIELDS = [
  "fromAccountId",
  "toAccountId",
  "amount",
  "amountIn",
  "occurredAt",
  "note",
] as const;
const NOT_FOUND = "No encontramos esa transferencia.";
const SAVE_ERROR = "No pudimos guardar la transferencia. Intenta de nuevo.";

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

function fieldError(field: TransferFormField, message: string): SaveTransferResult {
  return { ok: false, message: "Revisa los campos marcados.", fieldErrors: { [field]: message } };
}

function failureToResult(reason: TransferFailureReason): SaveTransferResult {
  switch (reason) {
    case "not_found":
      return { ok: false, message: NOT_FOUND };
    case "same_account":
      return fieldError("toAccountId", "Elige una cuenta distinta a la de origen.");
    case "from_invalid":
      return fieldError("fromAccountId", "Cuenta inválida.");
    case "to_invalid":
      return fieldError("toAccountId", "Cuenta inválida.");
    case "from_archived":
      return fieldError("fromAccountId", "La cuenta está archivada. Elige otra.");
    case "to_archived":
      return fieldError("toAccountId", "La cuenta está archivada. Elige otra.");
    case "currency_changed":
      return {
        ok: false,
        message: "La moneda de una cuenta cambió. Revisa los montos y vuelve a guardar.",
      };
    case "amount_mismatch":
      return fieldError(
        "amount",
        "Con la misma moneda, el monto enviado y recibido debe ser igual.",
      );
    case "conflict":
      return {
        ok: false,
        message: "Los datos cambiaron mientras guardabas. Intenta de nuevo.",
      };
  }
}

export async function saveTransferAction(formData: FormData): Promise<SaveTransferResult> {
  const userId = await requireUser();

  const rawGroup = str(formData, "groupId");
  let groupId: string | null = null;
  if (rawGroup !== "") {
    const parsedGroup = transferGroupIdSchema.safeParse(rawGroup);
    if (!parsedGroup.success) return { ok: false, message: "Transferencia inválida." };
    groupId = parsedGroup.data;
  }

  const parsed = formSchema.safeParse({
    fromAccountId: str(formData, "fromAccountId"),
    toAccountId: str(formData, "toAccountId"),
    amount: str(formData, "amount"),
    amountIn: str(formData, "amountIn"),
    occurredAt: str(formData, "occurredAt"),
    note: str(formData, "note"),
  });
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>;
    const fieldErrors: Partial<Record<TransferFormField, string>> = {};
    for (const key of FIELDS) {
      const first = flat[key]?.[0];
      if (first) fieldErrors[key] = first;
    }
    return { ok: false, message: "Revisa los campos marcados.", fieldErrors };
  }
  const data = parsed.data;

  const currencies = await getAccountCurrencies(userId, [data.fromAccountId, data.toAccountId]);
  const fromCurrency = currencies.get(data.fromAccountId);
  const toCurrency = currencies.get(data.toAccountId);
  if (!fromCurrency) return fieldError("fromAccountId", "Cuenta inválida.");
  if (!toCurrency) return fieldError("toAccountId", "Cuenta inválida.");

  const out = parseMoneyInput(data.amount, fromCurrency);
  if (!out.ok) return fieldError("amount", out.error);
  if (out.minor === 0) return fieldError("amount", "El monto debe ser mayor a 0.");

  let amountInMinor = out.minor;
  if (fromCurrency !== toCurrency) {
    if (data.amountIn === "") return fieldError("amountIn", "Ingresa el monto recibido.");
    const inn = parseMoneyInput(data.amountIn, toCurrency);
    if (!inn.ok) return fieldError("amountIn", inn.error);
    if (inn.minor === 0) return fieldError("amountIn", "El monto debe ser mayor a 0.");
    amountInMinor = inn.minor;
  }

  const input: TransferInput = {
    fromAccountId: data.fromAccountId,
    toAccountId: data.toAccountId,
    fromCurrency,
    toCurrency,
    amountOutMinor: out.minor,
    amountInMinor,
    occurredAt: data.occurredAt,
    note: data.note === "" ? null : data.note,
  };

  let res;
  try {
    res = groupId
      ? await updateTransfer(userId, groupId, input)
      : await createTransfer(userId, input);
  } catch (err) {
    console.error(err);
    return { ok: false, message: SAVE_ERROR };
  }
  if (!res.ok) return failureToResult(res.reason);

  revalidatePath("/movimientos");
  revalidatePath("/cuentas");
  revalidatePath("/dashboard");
  return {
    ok: true,
    message: groupId ? "Transferencia actualizada." : "Transferencia registrada.",
  };
}

export async function deleteTransferAction(groupId: string): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsedId = transferGroupIdSchema.safeParse(groupId);
  if (!parsedId.success) return { ok: false, message: "Transferencia inválida." };

  let res;
  try {
    res = await deleteTransfer(userId, parsedId.data);
  } catch (err) {
    console.error(err);
    return { ok: false, message: "No pudimos eliminar la transferencia. Intenta de nuevo." };
  }
  if (!res.ok) return { ok: false, message: NOT_FOUND };

  revalidatePath("/movimientos");
  revalidatePath("/cuentas");
  revalidatePath("/dashboard");
  return { ok: true, message: "Transferencia eliminada." };
}
