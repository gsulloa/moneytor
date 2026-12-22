"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getBankFormat } from "@/lib/bank-formats";
import { acceptFileBalance, latestFileBalance } from "@/lib/bank-formats/latest-balance";
import {
  bankExternalAccount,
  bankImportRange,
  bankPreviewWithoutAccount,
  buildBankImportPreview,
  buildBankImportWrite,
  chooseBankImportAccount,
  confirmBankImportRequestSchema,
  planBankImport,
  previewBankImportRequestSchema,
  type ConfirmBankImportResult,
  type PreviewBankImportResult,
} from "@/lib/bank-import";
import { importFileBaseName } from "@/lib/import";
import { todayInTimeZone } from "@/lib/periods";
import { importSource } from "@/lib/transaction-source";
import { requireUser } from "@/server/auth";
import { executeBankImport, loadBankImportData } from "@/server/bank-imports";

const INVALID = "Datos de importación inválidos.";
const LOAD_ERROR = "No pudimos revisar el archivo. Intenta de nuevo.";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

type RequestData = {
  formatId: "santander-es";
  fileName: string;
  sheet: { name: string | null; rows: (string | number | boolean | null)[][] };
  accountId: string | null;
};

async function prepare(userId: string, data: RequestData) {
  const format = getBankFormat(data.formatId);
  if (!format.detect(data.sheet)) {
    return {
      ok: false as const,
      message: `El archivo no tiene el formato de la exportación de ${format.label}.`,
    };
  }
  const parsed = format.parse(data.sheet);
  if (!parsed.ok) return { ok: false as const, message: parsed.errors.join(" ") };
  const external = bankExternalAccount(format, parsed.account);
  const range = bankImportRange(parsed.movements);
  let db;
  try {
    db = await loadBankImportData(userId, {
      provider: format.providerId,
      externalRef: external.ref,
      externalIds: parsed.movements.map((m) => m.externalId),
      from: range.from,
      to: range.to,
    });
  } catch (err) {
    console.error(err);
    return { ok: false as const, message: LOAD_ERROR };
  }
  const choice = chooseBankImportAccount({
    accounts: db.accounts,
    external,
    requestedId: data.accountId,
  });
  if (!choice.ok) return { ok: false as const, message: choice.error };
  return { ok: true as const, format, parsed, external, db, choice };
}

export async function previewBankImportAction(input: unknown): Promise<PreviewBankImportResult> {
  const userId = await requireUser();
  const safe = previewBankImportRequestSchema.safeParse(input);
  if (!safe.success) return { ok: false, message: INVALID };
  const prep = await prepare(userId, safe.data);
  if (!prep.ok) return { ok: false, message: prep.message };
  const { format, parsed, db, choice } = prep;
  if (choice.account === null) {
    return { ok: true, preview: bankPreviewWithoutAccount(format, parsed, choice.warnings) };
  }
  try {
    const { plan, warnings } = planBankImport({
      format,
      parsed,
      account: choice.account,
      existingExternalKeys: db.existingKeys,
      windowTxs: db.windowTxs,
      categories: db.categories,
      history: db.history,
      fxHistory: db.fxHistory,
    });
    return {
      ok: true,
      preview: buildBankImportPreview({
        format,
        parsed,
        choice: { ...choice, account: choice.account },
        plan,
        warnings,
      }),
    };
  } catch (err) {
    console.error(err);
    return { ok: false, message: LOAD_ERROR };
  }
}

export async function confirmBankImportAction(input: unknown): Promise<ConfirmBankImportResult> {
  const userId = await requireUser();
  const safe = confirmBankImportRequestSchema.safeParse(input);
  if (!safe.success) return { ok: false, message: INVALID };
  const data = safe.data;
  const prep = await prepare(userId, data);
  if (!prep.ok) return { ok: false, message: prep.message };
  const { format, parsed, external, db, choice } = prep;
  if (choice.account === null) return { ok: false, message: INVALID };

  const failure = {
    ok: false as const,
    message: "No pudimos importar el archivo. No se guardó ningún movimiento. Intenta de nuevo.",
  };
  let write;
  try {
    const { plan } = planBankImport({
      format,
      parsed,
      account: choice.account,
      existingExternalKeys: db.existingKeys,
      windowTxs: db.windowTxs,
      categories: db.categories,
      history: db.history,
      fxHistory: db.fxHistory,
    });
    const built = buildBankImportWrite({
      plan,
      overrides: data.categoryOverrides,
      categories: db.categories,
      newId: randomUUID,
    });
    if (!built.ok) return { ok: false, message: built.error };
    write = built.write;
  } catch (err) {
    console.error(err);
    return failure;
  }

  if (write.creates.length + write.links.length + write.conversions.length === 0) {
    return {
      ok: true,
      message: "No había nada nuevo que importar: todo ya estaba en moneytor.",
    };
  }

  // Saldo con fecha futura: no se guarda el snapshot y se avisa.
  const fileBalance = acceptFileBalance(latestFileBalance(parsed.movements), todayInTimeZone());
  let result;
  try {
    result = await executeBankImport(userId, {
      ...write,
      accountId: choice.account.id,
      currency: parsed.account.currency,
      fileName: importFileBaseName(data.fileName),
      provider: format.providerId,
      externalRef: external.ref,
      source: importSource(format.id),
      // Del archivo reparseado aquí, nunca del cliente (#116).
      balanceSnapshot: fileBalance.balance,
    });
  } catch (err) {
    console.error(err);
    return failure;
  }
  if (!result.ok) {
    return {
      ok: false,
      message:
        "Algo cambió mientras importabas (otra importación, una cuenta o una categoría). No se guardó nada; vuelve a cargar el archivo.",
    };
  }

  revalidatePath("/movimientos");
  revalidatePath("/movimientos/importar");
  revalidatePath("/cuentas");
  revalidatePath("/dashboard");
  if (result.categoriesCreated > 0) revalidatePath("/categorias");

  const parts: string[] = [];
  if (result.created > 0) {
    parts.push(
      `Se ${result.created === 1 ? "importó" : "importaron"} ${plural(result.created, "movimiento", "movimientos")}.`,
    );
  }
  if (result.linked > 0) {
    parts.push(`Se enlazaron ${result.linked} con movimientos que ya tenías.`);
  }
  if (result.converted > 0) {
    parts.push(
      `${plural(result.converted, "pasó", "pasaron")} a ser ${result.converted === 1 ? "transferencia" : "transferencias"}.`,
    );
  }
  if (result.categoriesCreated > 0) parts.push("Se creó la categoría «Por categorizar».");
  if (fileBalance.rejected) {
    parts.push("Aviso: el saldo del archivo tiene fecha futura y no se guardó.");
  }
  if (result.importId === null) {
    parts.push("No se creó una importación: no hay nada que deshacer.");
  }
  return { ok: true, message: parts.join(" ") };
}
