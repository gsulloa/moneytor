"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  ACCOUNT_NAME_MAX,
  ACCOUNT_TYPES,
  type AccountActionResult,
  type AccountFormField,
  type AccountFormState,
  type AccountInput,
} from "@/lib/accounts";
import { CURRENCY_CODES, parseMoneyInput } from "@/lib/money";
import { requireUser } from "@/server/auth";
import {
  createAccount,
  deleteAccount,
  setAccountArchived,
  updateAccount,
  type AccountMutationResult,
} from "@/server/accounts";

const GENERIC_ERROR = "No pudimos guardar los cambios. Intenta de nuevo.";
const INVALID_MONEY = "Monto inválido. Usa el formato 100.000 o 1.234,56.";

const idSchema = z.uuid({ error: "Cuenta inválida." });
const accountFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "Ingresa un nombre." })
    .max(ACCOUNT_NAME_MAX, { error: `Máximo ${ACCOUNT_NAME_MAX} caracteres.` }),
  type: z.enum(ACCOUNT_TYPES, { error: "Elige un tipo de cuenta." }),
  currency: z.enum(CURRENCY_CODES, { error: "Elige una moneda válida." }),
  initialBalance: z.string().trim().max(30, { error: INVALID_MONEY }),
});

type FormValues = { name: string; type: string; currency: string; initialBalance: string };

function readAccountForm(
  formData: FormData,
): { ok: true; input: AccountInput; values: FormValues } | { ok: false; state: AccountFormState } {
  const str = (k: string) => {
    const v = formData.get(k);
    return typeof v === "string" ? v : "";
  };
  const values: FormValues = {
    name: str("name"),
    type: str("type"),
    currency: str("currency"),
    initialBalance: str("initialBalance"),
  };
  const parsed = accountFormSchema.safeParse(values);
  const fieldErrors: Partial<Record<AccountFormField, string>> = {};
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors as Partial<Record<AccountFormField, string[]>>;
    for (const key of Object.keys(flat) as AccountFormField[]) {
      const first = flat[key]?.[0];
      if (first) fieldErrors[key] = first;
    }
  }
  let minor = 0;
  if (parsed.success) {
    const raw = parsed.data.initialBalance === "" ? "0" : parsed.data.initialBalance;
    const money = parseMoneyInput(raw, parsed.data.currency, { allowNegative: true });
    if (money.ok) minor = money.minor;
    else fieldErrors.initialBalance = money.error;
  }
  if (!parsed.success || Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      state: { status: "error", message: "Revisa los campos marcados.", fieldErrors, values },
    };
  }
  return {
    ok: true,
    values,
    input: {
      name: parsed.data.name,
      type: parsed.data.type,
      currency: parsed.data.currency,
      initialBalanceMinor: minor,
    },
  };
}

export async function createAccountAction(
  _prev: AccountFormState,
  formData: FormData,
): Promise<AccountFormState> {
  const userId = await requireUser();
  const r = readAccountForm(formData);
  if (!r.ok) return r.state;
  try {
    await createAccount(userId, r.input);
  } catch (err) {
    console.error(err);
    return { status: "error", message: GENERIC_ERROR, values: r.values };
  }
  revalidatePath("/cuentas");
  return { status: "success", message: "Cuenta creada." };
}

export async function updateAccountAction(
  _prev: AccountFormState,
  formData: FormData,
): Promise<AccountFormState> {
  const userId = await requireUser();
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { status: "error", message: "Cuenta inválida." };
  const r = readAccountForm(formData);
  if (!r.ok) return r.state;
  let res: AccountMutationResult;
  try {
    res = await updateAccount(userId, id.data, r.input);
  } catch (err) {
    console.error(err);
    return { status: "error", message: GENERIC_ERROR, values: r.values };
  }
  if (!res.ok) {
    if (res.reason === "not_found") {
      return { status: "error", message: "No encontramos esa cuenta.", values: r.values };
    }
    return {
      status: "error",
      message: "No puedes cambiar la moneda de una cuenta con movimientos.",
      fieldErrors: { currency: "La cuenta tiene movimientos." },
      values: r.values,
    };
  }
  revalidatePath("/cuentas");
  return { status: "success", message: "Cuenta actualizada." };
}

async function mutate(
  id: string,
  run: (userId: string, id: string) => Promise<AccountMutationResult>,
  successMessage: string,
  hasTransactionsMessage?: string,
): Promise<AccountActionResult> {
  const userId = await requireUser();
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) return { ok: false, message: "Cuenta inválida." };
  let res: AccountMutationResult;
  try {
    res = await run(userId, parsed.data);
  } catch (err) {
    console.error(err);
    return { ok: false, message: GENERIC_ERROR };
  }
  if (!res.ok) {
    return {
      ok: false,
      message:
        res.reason === "not_found"
          ? "No encontramos esa cuenta."
          : (hasTransactionsMessage ?? GENERIC_ERROR),
    };
  }
  revalidatePath("/cuentas");
  return { ok: true, message: successMessage };
}

export async function archiveAccountAction(id: string): Promise<AccountActionResult> {
  return mutate(id, (u, i) => setAccountArchived(u, i, true), "Cuenta archivada.");
}

export async function unarchiveAccountAction(id: string): Promise<AccountActionResult> {
  return mutate(id, (u, i) => setAccountArchived(u, i, false), "Cuenta desarchivada.");
}

export async function deleteAccountAction(id: string): Promise<AccountActionResult> {
  return mutate(
    id,
    deleteAccount,
    "Cuenta eliminada.",
    "La cuenta tiene movimientos: archívala en vez de eliminarla.",
  );
}
