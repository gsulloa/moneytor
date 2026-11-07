import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { budgets, categories, transactions, type Category } from "@/db/schema";
import { DEFAULT_CATEGORIES, type CategoryInput } from "@/lib/categories";

// Uso de la categoría (correlacionado con la fila de `categories` de la sentencia externa).
const categoryInUse = sql`(exists (select 1 from ${transactions} where ${transactions.categoryId} = ${categories.id}) or exists (select 1 from ${budgets} where ${budgets.categoryId} = ${categories.id}))`;

// Drizzle envuelve los errores del driver en DrizzleQueryError (el código pg queda en `cause`).
function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

export type CategoryRow = Pick<
  Category,
  "id" | "name" | "kind" | "color" | "icon" | "archivedAt"
>;
const rowColumns = {
  id: categories.id,
  name: categories.name,
  kind: categories.kind,
  color: categories.color,
  icon: categories.icon,
  archivedAt: categories.archivedAt,
};

/** Inserta el set por defecto; idempotente y seguro ante carreras (índice único). */
export async function ensureDefaultCategories(userId: string): Promise<void> {
  await getDb()
    .insert(categories)
    .values(
      DEFAULT_CATEGORIES.map((c) => ({
        userId,
        name: c.name,
        kind: c.kind,
        color: c.color,
        icon: c.icon,
      })),
    )
    .onConflictDoNothing();
}

/**
 * Lista las categorías del usuario (activas y archivadas). Siembra el set por
 * defecto si el usuario no tiene ninguna (incluidas archivadas). MT-6/MT-8:
 * usar esta función para listar categorías.
 */
export async function listCategories(userId: string): Promise<CategoryRow[]> {
  const selectAll = () =>
    getDb()
      .select(rowColumns)
      .from(categories)
      .where(eq(categories.userId, userId))
      .orderBy(asc(sql`lower(${categories.name})`));
  let rows = await selectAll();
  if (rows.length === 0) {
    await ensureDefaultCategories(userId);
    rows = await selectAll();
  }
  return rows;
}

export type CategoryMutationError = "not_found" | "duplicate" | "kind_locked";
export type CategoryMutationResult =
  | { ok: true }
  | { ok: false; error: CategoryMutationError };

/** Crea una categoría del usuario; `duplicate` si el nombre ya existe (case-insensitive). */
export async function createCategory(
  userId: string,
  input: CategoryInput,
): Promise<CategoryMutationResult> {
  try {
    await getDb().insert(categories).values({ userId, ...input });
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, error: "duplicate" };
    throw e;
  }
  return { ok: true };
}

/** Edita una categoría del usuario; el `kind` no cambia si la categoría tiene uso. */
export async function updateCategory(
  userId: string,
  id: string,
  input: CategoryInput,
): Promise<CategoryMutationResult> {
  let updated: { id: string }[];
  try {
    updated = await getDb()
      .update(categories)
      .set({ name: input.name, kind: input.kind, color: input.color, icon: input.icon })
      .where(
        and(
          eq(categories.id, id),
          eq(categories.userId, userId),
          sql`(${categories.kind} = ${input.kind} or not ${categoryInUse})`,
        ),
      )
      .returning({ id: categories.id });
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, error: "duplicate" };
    throw e;
  }
  if (updated.length > 0) return { ok: true };

  const existing = await getDb()
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .limit(1);
  return { ok: false, error: existing.length === 0 ? "not_found" : "kind_locked" };
}

/** Archiva o restaura una categoría del usuario. */
export async function setCategoryArchived(
  userId: string,
  id: string,
  archived: boolean,
): Promise<CategoryMutationResult> {
  const updated = await getDb()
    .update(categories)
    .set({ archivedAt: archived ? new Date() : null })
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .returning({ id: categories.id });
  return updated.length > 0 ? { ok: true } : { ok: false, error: "not_found" };
}

export type DeleteCategoryResult = "deleted" | "archived" | "not_found";

/**
 * Borra la categoría si no tiene movimientos ni presupuestos; si tiene uso la archiva.
 * Solo se borran categorías sin uso; la FK `no action` respalda el chequeo ante carreras.
 */
export async function deleteCategory(
  userId: string,
  id: string,
): Promise<DeleteCategoryResult> {
  try {
    const deleted = await getDb()
      .delete(categories)
      .where(
        and(eq(categories.id, id), eq(categories.userId, userId), sql`not ${categoryInUse}`),
      )
      .returning({ id: categories.id });
    if (deleted.length > 0) return "deleted";
  } catch (e) {
    if (pgErrorCode(e) !== FOREIGN_KEY_VIOLATION) throw e; // carrera: pasó a tener uso
  }
  const archived = await getDb()
    .update(categories)
    .set({ archivedAt: sql`coalesce(${categories.archivedAt}, now())` })
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .returning({ id: categories.id });
  return archived.length > 0 ? "archived" : "not_found";
}
