"use server";

import { revalidatePath } from "next/cache";
import { parseMoneyInput } from "@/lib/money";
import type { TransactionActionResult } from "@/lib/transactions";
import {
  CONVERSION_FAILURE_MESSAGES,
  conversionCandidatesInputSchema,
  convertToTransferInputSchema,
  revertConversionInputSchema,
  type ConversionCandidatesResult,
  type ConvertToTransferResult,
} from "@/lib/transfer-conversion";
import { requireUser } from "@/server/auth";
import {
  convertToTransfer,
  getConversionSource,
  listConversionCandidates,
  revertConversion,
  type ConvertInput,
} from "@/server/transfer-conversions";
import { getAccountCurrencies } from "@/server/transfers";

function revalidateAll() {
  for (const p of [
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

export async function getConversionCandidatesAction(
  input: unknown,
): Promise<ConversionCandidatesResult> {
  const userId = await requireUser();
  const parsed = conversionCandidatesInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Búsqueda inválida." };
  try {
    const page = await listConversionCandidates(
      userId,
      parsed.data.sourceId,
      parsed.data.search ?? null,
    );
    return { ok: true, ...page };
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos cargar los candidatos. Intenta de nuevo." };
  }
}

export async function convertToTransferAction(input: unknown): Promise<ConvertToTransferResult> {
  const userId = await requireUser();
  const parsed = convertToTransferInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  }
  const data = parsed.data;
  try {
    let convertInput: ConvertInput;
    if (data.mode === "pair") {
      convertInput = { mode: "pair", sourceId: data.sourceId, counterpartId: data.counterpartId };
    } else {
      const [source, currencies] = await Promise.all([
        getConversionSource(userId, data.sourceId),
        getAccountCurrencies(userId, [data.accountId]),
      ]);
      if (!source) return { ok: false, message: CONVERSION_FAILURE_MESSAGES.not_found };
      const targetCurrency = currencies.get(data.accountId);
      if (!targetCurrency) return { ok: false, message: CONVERSION_FAILURE_MESSAGES.account_invalid };
      let amountMinor: number;
      if (source.accountCurrency === targetCurrency) {
        amountMinor = source.amountMinor; // misma moneda: se ignora el monto del cliente
      } else {
        const m = parseMoneyInput(data.amount, targetCurrency);
        if (!m.ok) return { ok: false, message: m.error };
        if (m.minor === 0) return { ok: false, message: "El monto debe ser mayor a 0." };
        amountMinor = m.minor;
      }
      convertInput = {
        mode: "create",
        sourceId: data.sourceId,
        accountId: data.accountId,
        currency: targetCurrency,
        amountMinor,
        occurredAt: data.occurredAt,
      };
    }
    const res = await convertToTransfer(userId, convertInput);
    if (!res.ok) return { ok: false, message: CONVERSION_FAILURE_MESSAGES[res.reason] };
    revalidateAll();
    return { ok: true, message: "Convertido en transferencia.", groupId: res.groupId };
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos convertir el movimiento. Intenta de nuevo." };
  }
}

export async function revertConversionAction(groupId: unknown): Promise<TransactionActionResult> {
  const userId = await requireUser();
  const parsed = revertConversionInputSchema.safeParse(groupId);
  if (!parsed.success) return { ok: false, message: "Transferencia inválida." };
  try {
    const res = await revertConversion(userId, parsed.data);
    if (!res.ok) {
      return {
        ok: false,
        message:
          res.reason === "not_converted"
            ? "Esta transferencia no nació de una conversión. Para quitarla, edítala o elimínala."
            : "No encontramos esa transferencia.",
      };
    }
    revalidateAll();
    return {
      ok: true,
      message:
        res.deleted > 0
          ? "Volvió a ingreso/gasto. Se eliminó la pata creada."
          : "Volvió a ingreso/gasto.",
    };
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos revertir la conversión. Intenta de nuevo." };
  }
}
