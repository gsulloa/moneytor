"use server";

import { revalidatePath } from "next/cache";
import {
  DUPLICATE_FAILURE_MESSAGES,
  duplicateGroupInputSchema,
  type DuplicateActionResult,
} from "@/lib/duplicates";
import { requireUser } from "@/server/auth";
import { dismissDuplicateGroup, resolveDuplicateGroup } from "@/server/duplicates";

function revalidateAll() {
  for (const p of [
    "/movimientos",
    "/movimientos/duplicados",
    "/movimientos/por-categorizar",
    "/dashboard",
    "/presupuestos",
    "/tickets",
    "/cuentas",
  ]) {
    revalidatePath(p);
  }
}

export async function resolveDuplicateAction(input: unknown): Promise<DuplicateActionResult> {
  const userId = await requireUser();
  const parsed = duplicateGroupInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  let res;
  try {
    res = await resolveDuplicateGroup(userId, parsed.data.ids);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos resolver el grupo. Intenta de nuevo." };
  }
  if (!res.ok) return { ok: false, message: DUPLICATE_FAILURE_MESSAGES[res.reason] };
  revalidateAll();
  const parts: string[] = [];
  if (res.deleted > 0) parts.push(`${res.deleted} borrado(s)`);
  if (res.marked > 0) parts.push(`${res.marked} marcado(s) como duplicado`);
  return { ok: true, message: `Listo: ${parts.join(" y ")}.` };
}

export async function dismissDuplicateAction(input: unknown): Promise<DuplicateActionResult> {
  const userId = await requireUser();
  const parsed = duplicateGroupInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Selección inválida." };
  let found: boolean;
  try {
    found = await dismissDuplicateGroup(userId, parsed.data.ids);
  } catch (e) {
    console.error(e);
    return { ok: false, message: "No pudimos descartar el grupo. Intenta de nuevo." };
  }
  if (!found) return { ok: false, message: DUPLICATE_FAILURE_MESSAGES.not_found };
  revalidatePath("/movimientos/duplicados");
  revalidatePath("/movimientos");
  return { ok: true, message: "Listo, no volverá a aparecer." };
}
