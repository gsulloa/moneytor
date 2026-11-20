"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import {
  confirmImportRequestSchema,
  importFileBaseName,
  importDuplicatesRequestSchema,
  importIdSchema,
  planImport,
  buildImportLegs,
  resolveImportRow,
  type ConfirmImportResult,
  type FindDuplicatesResult,
} from "@/lib/import";
import {
  applyImportCategorySuggestions,
  buildSuggestionCategorizer,
  suggestImportCategories,
} from "@/lib/category-suggestions";
import { APP_TIME_ZONE, todayInTimeZone } from "@/lib/periods";
import { requireUser } from "@/server/auth";
import { listCategoryHistory } from "@/server/category-suggestions";
import { deleteImport, executeImport, findDuplicateLines, listImportRefs } from "@/server/imports";

const INVALID = "Datos de importación inválidos.";

export async function findImportDuplicatesAction(input: unknown): Promise<FindDuplicatesResult> {
  const userId = await requireUser();
  const parsed = importDuplicatesRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: INVALID };
  try {
    const [refs, history] = await Promise.all([listImportRefs(userId), listCategoryHistory(userId)]);
    const categorizer = buildSuggestionCategorizer(refs.categories, history);
    const suggestions = suggestImportCategories(parsed.data.rows, categorizer);
    const rows = applyImportCategorySuggestions(parsed.data.rows, suggestions);
    const ctx = { ...refs, today: todayInTimeZone(), createMissingCategories: true };
    const resolved = rows.map((p) => resolveImportRow(p, ctx));
    const lines = await findDuplicateLines(userId, resolved);
    return { ok: true, duplicateLines: [...lines], suggestedCategories: suggestions };
  } catch (err) {
    console.error(err);
    return { ok: false, message: "No pudimos revisar duplicados. Intenta de nuevo." };
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export async function confirmImportAction(input: unknown): Promise<ConfirmImportResult> {
  const userId = await requireUser();
  const parsed = confirmImportRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: INVALID };
  const { rows, createMissingCategories, skipDuplicates } = parsed.data;

  let plan: ReturnType<typeof planImport>;
  try {
    const refs = await listImportRefs(userId);
    const ctx = { ...refs, today: todayInTimeZone(), createMissingCategories };
    const resolved = rows.map((p) => resolveImportRow(p, ctx));
    const dbDuplicates = await findDuplicateLines(userId, resolved);
    plan = planImport(rows, ctx, skipDuplicates, dbDuplicates);
  } catch (err) {
    console.error(err);
    return {
      ok: false,
      message: "No pudimos importar el archivo. No se guardó ningún movimiento. Intenta de nuevo.",
    };
  }

  if (plan.errors.length > 0) {
    return {
      ok: false,
      message: "Algunas filas ya no son válidas. Revisa la vista previa.",
      rowErrors: plan.errors,
    };
  }
  if (plan.toInsert.length === 0) {
    return {
      ok: true,
      imported: 0,
      skippedDuplicates: plan.skippedDuplicates,
      createdCategories: 0,
      message: "No había movimientos nuevos para importar: todos eran posibles duplicados.",
    };
  }

  const newCategoryIds = new Map(plan.newCategories.map((c) => [c.key, randomUUID()]));
  let result;
  try {
    const legs = buildImportLegs(plan.toInsert, newCategoryIds, randomUUID);
    result = await executeImport(userId, {
      fileName: importFileBaseName(parsed.data.fileName),
      rowCount: plan.toInsert.length,
      legs,
      newCategories: plan.newCategories.map((c) => ({
        id: newCategoryIds.get(c.key) as string,
        name: c.name,
        kind: c.kind,
      })),
    });
  } catch (err) {
    console.error(err);
    return {
      ok: false,
      message: "No pudimos importar el archivo. No se guardó ningún movimiento. Intenta de nuevo.",
    };
  }
  if (!result.ok) {
    return {
      ok: false,
      message:
        result.reason === "duplicate_category"
          ? "Ya existe una categoría con uno de esos nombres. No se guardó nada; vuelve a cargar el archivo."
          : "Una cuenta o categoría cambió mientras importabas (por ejemplo, se archivó). No se guardó nada; vuelve a cargar el archivo.",
    };
  }

  revalidatePath("/movimientos");
  revalidatePath("/movimientos/importar");
  revalidatePath("/cuentas");
  if (result.categories > 0) revalidatePath("/categorias");

  const imported = plan.toInsert.length;
  let message = `Se ${imported === 1 ? "importó" : "importaron"} ${plural(imported, "movimiento", "movimientos")}.`;
  if (plan.skippedDuplicates > 0) {
    message += ` Se ${plan.skippedDuplicates === 1 ? "omitió" : "omitieron"} ${plural(plan.skippedDuplicates, "posible duplicado", "posibles duplicados")}.`;
  }
  if (result.categories > 0) {
    message += ` Se ${result.categories === 1 ? "creó" : "crearon"} ${plural(result.categories, "categoría", "categorías")}.`;
  }
  return {
    ok: true,
    message,
    imported,
    skippedDuplicates: plan.skippedDuplicates,
    createdCategories: result.categories,
  };
}

export async function undoImportAction(
  importId: string,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const userId = await requireUser();
  const parsedId = importIdSchema.safeParse(importId);
  if (!parsedId.success) return { ok: false, message: "No encontramos esa importación." };
  let res;
  try {
    res = await deleteImport(userId, parsedId.data);
  } catch (err) {
    console.error(err);
    return { ok: false, message: "No pudimos deshacer la importación. Intenta de nuevo." };
  }
  if (!res.ok) {
    if (res.reason === "blocked") {
      const fecha = new Intl.DateTimeFormat("es-CL", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: APP_TIME_ZONE,
      }).format(new Date(res.blockedBy.createdAt));
      return {
        ok: false,
        message: `No se puede deshacer todavía: la importación «${res.blockedBy.fileName}» del ${fecha} convirtió movimientos de esta en transferencias. Deshaz esa primero.`,
      };
    }
    if (res.reason === "blocked_app_conversion") {
      return {
        ok: false,
        message:
          "No se puede deshacer todavía: algunos movimientos de esta importación forman parte de transferencias que convertiste en la app. Usa «Volver a ingreso/gasto» en esas transferencias y vuelve a intentar.",
      };
    }
    return { ok: false, message: "No encontramos esa importación." };
  }
  revalidatePath("/movimientos");
  revalidatePath("/movimientos/importar");
  revalidatePath("/cuentas");
  const restoredNote =
    res.restored === 1
      ? " 1 movimiento volvió a ser gasto o ingreso."
      : res.restored > 1
        ? ` ${res.restored} movimientos volvieron a ser gasto o ingreso.`
        : "";
  return { ok: true, message: `Importación deshecha.${restoredNote}` };
}
