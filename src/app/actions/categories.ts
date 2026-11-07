"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/server/auth";
import {
  createCategory,
  deleteCategory,
  setCategoryArchived,
  updateCategory,
} from "@/server/categories";
import {
  CATEGORY_KIND_LABELS,
  categoryIdSchema,
  categoryInputSchema,
} from "@/lib/categories";

export type SaveCategoryResult =
  | { ok: true; message: string }
  | {
      ok: false;
      message: string;
      fieldErrors?: Partial<Record<"name" | "kind" | "color" | "icon", string>>;
    };
export type CategoryActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

const NOT_FOUND = "No encontramos esa categoría.";

export async function saveCategoryAction(formData: FormData): Promise<SaveCategoryResult> {
  const userId = await requireUser();

  const rawId = formData.get("id");
  let id: string | null = null;
  if (typeof rawId === "string" && rawId !== "") {
    const parsedId = categoryIdSchema.safeParse(rawId);
    if (!parsedId.success) return { ok: false, message: "Categoría inválida." };
    id = parsedId.data;
  }

  const parsed = categoryInputSchema.safeParse({
    name: formData.get("name"),
    kind: formData.get("kind"),
    color: formData.get("color"),
    icon: formData.get("icon"),
  });
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors;
    const fieldErrors: Partial<Record<"name" | "kind" | "color" | "icon", string>> = {};
    for (const key of ["name", "kind", "color", "icon"] as const) {
      const first = flat[key]?.[0];
      if (first) fieldErrors[key] = first;
    }
    return { ok: false, message: "Revisa los campos marcados.", fieldErrors };
  }
  const data = parsed.data;

  const result = id
    ? await updateCategory(userId, id, data)
    : await createCategory(userId, data);

  if (!result.ok) {
    switch (result.error) {
      case "duplicate": {
        const message = `Ya tienes una categoría de ${CATEGORY_KIND_LABELS[data.kind].plural.toLowerCase()} llamada "${data.name}" (revisa también las archivadas).`;
        return { ok: false, message, fieldErrors: { name: message } };
      }
      case "kind_locked":
        return {
          ok: false,
          message:
            "No puedes cambiar el tipo: esta categoría ya tiene movimientos o presupuestos.",
        };
      case "not_found":
        return { ok: false, message: NOT_FOUND };
    }
  }

  revalidatePath("/categorias");
  return { ok: true, message: id ? "Categoría actualizada." : "Categoría creada." };
}

export async function setCategoryArchivedAction(
  id: string,
  archived: boolean,
): Promise<CategoryActionResult> {
  const userId = await requireUser();
  const parsed = z.object({ id: categoryIdSchema, archived: z.boolean() }).safeParse({
    id,
    archived,
  });
  if (!parsed.success) return { ok: false, message: "Categoría inválida." };

  const result = await setCategoryArchived(userId, parsed.data.id, parsed.data.archived);
  if (!result.ok) return { ok: false, message: NOT_FOUND };

  revalidatePath("/categorias");
  return {
    ok: true,
    message: parsed.data.archived ? "Categoría archivada." : "Categoría restaurada.",
  };
}

export async function deleteCategoryAction(id: string): Promise<CategoryActionResult> {
  const userId = await requireUser();
  const parsed = categoryIdSchema.safeParse(id);
  if (!parsed.success) return { ok: false, message: "Categoría inválida." };

  const result = await deleteCategory(userId, parsed.data);
  if (result === "not_found") return { ok: false, message: NOT_FOUND };

  revalidatePath("/categorias");
  return {
    ok: true,
    message:
      result === "deleted"
        ? "Categoría eliminada."
        : "La categoría tiene movimientos o presupuestos, así que la archivamos en vez de eliminarla.",
  };
}
