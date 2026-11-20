// Escritura atómica: una sola transacción por corrida (todo o nada).
// Los movimientos nuevos cuelgan de una fila de `imports` para poder deshacer la corrida desde la app.
// `link:existing` NO pone import_id: deshacer no debe borrar un movimiento cargado a mano.
// Las conversiones (D9) guardan el estado previo de la pata en `converted_by_import_id` y
// `pre_conversion_category_id` para que "Deshacer importación" la restaure.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";
import {
  accounts,
  categories,
  imports,
  transactions,
  type NewTransaction,
} from "../../../src/db/schema.ts";
import { DEFAULT_CATEGORY_COLOR } from "../../../src/lib/categories.ts";
import { UNIQUE_VIOLATION, pgErrorCode } from "../../../src/lib/pg-errors.ts";
import { BANK_SYNC_SOURCE_PREFIX, bankSyncSource } from "../../../src/lib/transaction-source.ts";
import {
  UNCATEGORIZED_CATEGORY_ICON,
  UNCATEGORIZED_CATEGORY_NAME,
  type EntryKind,
} from "./categorize.ts";
import type { ScriptDb } from "./db.ts";
import type { SyncPlan } from "./engine.ts";
import { BankSyncError } from "./errors.ts";
import type { DateRange, ProviderId } from "./provider.ts";

export type CommitResult = {
  importId: string | null;
  created: number;
  linked: number;
  transfers: number;
  converted: number;
  categoriesCreated: number;
};

const INSERT_BATCH = 500;

function kindLabel(kind: EntryKind): string {
  return kind === "expense" ? "gasto" : "ingreso";
}

export async function commitPlan(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  range: DateRange,
  plan: SyncPlan,
): Promise<CommitResult> {
  const { creates, links, transfers, conversions } = plan;
  if (
    creates.length === 0 &&
    links.length === 0 &&
    transfers.length === 0 &&
    conversions.length === 0
  ) {
    return { importId: null, created: 0, linked: 0, transfers: 0, converted: 0, categoriesCreated: 0 };
  }
  const rowCount = creates.length + transfers.length + conversions.length;
  const source = bankSyncSource(provider);

  try {
    return await db.transaction(async (tx) => {
      // 1. Guard de cuentas: del usuario, activas y con la moneda planificada (bloqueadas hasta el commit).
      const expectedCurrency = new Map<string, string | null>();
      for (const l of links) if (!expectedCurrency.has(l.accountId)) expectedCurrency.set(l.accountId, null);
      for (const c of creates) expectedCurrency.set(c.accountId, c.currency);
      for (const t of transfers) {
        expectedCurrency.set(t.out.accountId, t.out.currency);
        expectedCurrency.set(t.in.accountId, t.in.currency);
      }
      for (const c of conversions) expectedCurrency.set(c.newLeg.accountId, c.newLeg.currency);
      const accountIds = [...expectedCurrency.keys()];
      const found = await tx
        .select({ id: accounts.id, currency: accounts.currency })
        .from(accounts)
        .where(
          and(
            eq(accounts.userId, userId),
            inArray(accounts.id, accountIds),
            isNull(accounts.archivedAt),
          ),
        )
        .for("share");
      const foundCurrency = new Map(found.map((a) => [a.id, a.currency]));
      for (const [id, currency] of expectedCurrency) {
        const actual = foundCurrency.get(id);
        if (actual === undefined || (currency !== null && actual !== currency)) {
          throw new BankSyncError(
            "conflict",
            "Una cuenta enlazada cambió (archivada, borrada o con otra moneda) durante la corrida. No se escribió nada.",
          );
        }
      }

      // 2. Respaldo: "Por categorizar" por tipo, creada si falta.
      const fallbackKinds = [
        ...new Set(creates.filter((c) => c.category.via === "respaldo").map((c) => c.type)),
      ];
      const fallbackIds = new Map<EntryKind, string>();
      let categoriesCreated = 0;
      if (fallbackKinds.length > 0) {
        const inserted = await tx
          .insert(categories)
          .values(
            fallbackKinds.map((kind) => ({
              userId,
              name: UNCATEGORIZED_CATEGORY_NAME,
              kind,
              color: DEFAULT_CATEGORY_COLOR,
              icon: UNCATEGORIZED_CATEGORY_ICON,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: categories.id });
        categoriesCreated = inserted.length;
        const rows = await tx
          .select({ id: categories.id, kind: categories.kind, archivedAt: categories.archivedAt })
          .from(categories)
          .where(
            and(
              eq(categories.userId, userId),
              inArray(categories.kind, fallbackKinds),
              sql`lower(${categories.name}) = lower(${UNCATEGORIZED_CATEGORY_NAME})`,
            ),
          );
        for (const kind of fallbackKinds) {
          const row = rows.find((r) => r.kind === kind);
          if (!row || row.archivedAt !== null) {
            throw new BankSyncError(
              "conflict",
              `La categoría «${UNCATEGORIZED_CATEGORY_NAME}» de ${kindLabel(kind)} está archivada. Restáurala en /categorias y vuelve a correr.`,
            );
          }
          fallbackIds.set(kind, row.id);
        }
      }

      // 3. Guard de las categorías existentes usadas por historial o reglas.
      const usedCategoryIds = [
        ...new Set(
          creates.flatMap((c) => (c.category.categoryId === null ? [] : [c.category.categoryId])),
        ),
      ];
      const categoryKinds = new Map<string, EntryKind>();
      if (usedCategoryIds.length > 0) {
        const rows = await tx
          .select({ id: categories.id, kind: categories.kind })
          .from(categories)
          .where(
            and(
              eq(categories.userId, userId),
              inArray(categories.id, usedCategoryIds),
              isNull(categories.archivedAt),
            ),
          )
          .for("share");
        for (const r of rows) categoryKinds.set(r.id, r.kind);
      }
      for (const c of creates) {
        if (c.category.categoryId !== null && categoryKinds.get(c.category.categoryId) !== c.type) {
          throw new BankSyncError(
            "conflict",
            "Una categoría cambió durante la corrida. No se escribió nada.",
          );
        }
      }

      // 4. Fila de importación (solo si hay movimientos nuevos).
      let importId: string | null = null;
      if (rowCount > 0) {
        const [imp] = await tx
          .insert(imports)
          .values({
            userId,
            fileName: `bank-sync:${provider} ${range.from}..${range.to}`,
            rowCount,
          })
          .returning({ id: imports.id });
        importId = imp.id;
      }

      // 5. Enlaces: marcan el movimiento existente con external_id y source.
      for (const l of links) {
        const updated = await tx
          .update(transactions)
          .set({ externalId: l.externalId, source })
          .where(
            and(
              eq(transactions.id, l.transactionId),
              eq(transactions.userId, userId),
              eq(transactions.accountId, l.accountId),
              isNull(transactions.externalId),
              eq(transactions.amountMinor, l.amountMinor),
            ),
          )
          .returning({ id: transactions.id });
        if (updated.length !== 1) {
          throw new BankSyncError(
            "conflict",
            "Un movimiento a enlazar cambió durante la corrida (¿otra corrida en paralelo?). No se escribió nada; vuelve a correr.",
          );
        }
      }

      // 5b. Conversiones (D9): la pata suelta creada por bank-sync pasa a transferencia y se crea la otra pata.
      const bankSyncLike = `${BANK_SYNC_SOURCE_PREFIX}%`;
      const conversionRows: NewTransaction[] = [];
      for (const c of conversions) {
        const groupId = randomUUID();
        const existingDirection = c.newDirection === "in" ? "out" : "in";
        const updated = await tx
          .update(transactions)
          .set({
            type: "transfer",
            categoryId: null,
            preConversionCategoryId: sql`${transactions.categoryId}`, // en SET se lee el valor anterior
            transferGroupId: groupId,
            transferDirection: existingDirection,
            convertedByImportId: importId,
          })
          .where(
            and(
              eq(transactions.id, c.existing.transactionId),
              eq(transactions.userId, userId),
              eq(transactions.accountId, c.existing.accountId),
              eq(transactions.type, c.existing.type),
              eq(transactions.amountMinor, c.existing.amountMinor),
              isNull(transactions.transferGroupId),
              isNull(transactions.reversalGroupId),
              isNull(transactions.duplicateOf),
              isNull(transactions.convertedByImportId),
              like(transactions.source, bankSyncLike),
              sql`exists (select 1 from ${imports} where ${imports.id} = ${transactions.importId} and ${imports.userId} = ${userId} and ${imports.fileName} like ${bankSyncLike})`,
            ),
          )
          .returning({
            id: transactions.id,
            occurredAt: transactions.occurredAt,
            note: transactions.note,
          });
        if (updated.length !== 1) {
          throw new BankSyncError(
            "conflict",
            "Un movimiento a convertir en transferencia cambió durante la corrida (¿otra corrida o una edición en paralelo?). No se escribió nada; vuelve a correr.",
          );
        }
        conversionRows.push({
          userId,
          accountId: c.newLeg.accountId,
          categoryId: null,
          type: "transfer",
          amountMinor: c.newLeg.amountMinor,
          occurredAt: updated[0].occurredAt,
          note: updated[0].note,
          transferGroupId: groupId,
          transferDirection: c.newDirection,
          externalId: c.newLeg.externalId,
          source,
          importId,
        });
      }

      // 6. Movimientos nuevos.
      const rows: NewTransaction[] = [];
      for (const c of creates) {
        rows.push({
          userId,
          accountId: c.accountId,
          categoryId: c.category.categoryId ?? fallbackIds.get(c.type) ?? null,
          type: c.type,
          amountMinor: c.amountMinor,
          occurredAt: c.occurredAt,
          note: c.note,
          externalId: c.externalId,
          source,
          importId,
        });
      }
      for (const t of transfers) {
        const transferGroupId = randomUUID();
        for (const [direction, leg] of [
          ["out", t.out],
          ["in", t.in],
        ] as const) {
          rows.push({
            userId,
            accountId: leg.accountId,
            categoryId: null,
            type: "transfer",
            amountMinor: leg.amountMinor,
            occurredAt: t.occurredAt,
            note: t.note,
            transferGroupId,
            transferDirection: direction,
            externalId: leg.externalId,
            source,
            importId,
          });
        }
      }
      rows.push(...conversionRows);
      let inserted = 0;
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        const res = await tx
          .insert(transactions)
          .values(rows.slice(i, i + INSERT_BATCH))
          .returning({ id: transactions.id });
        inserted += res.length;
      }
      if (inserted !== creates.length + 2 * transfers.length + conversions.length) {
        throw new BankSyncError("db", "No se insertaron todas las filas esperadas. No se escribió nada.");
      }

      return {
        importId,
        created: creates.length,
        linked: links.length,
        transfers: transfers.length,
        converted: conversions.length,
        categoriesCreated,
      };
    });
  } catch (e) {
    if (e instanceof BankSyncError) throw e;
    if (pgErrorCode(e) === UNIQUE_VIOLATION) {
      throw new BankSyncError(
        "conflict",
        "Otra corrida ya escribió algunos de estos movimientos. No se escribió nada; vuelve a correr para ver el estado actual.",
      );
    }
    // Drizzle envuelve el error del driver; el mensaje útil está en `cause` (el de Drizzle incluye los parámetros).
    const cause = (e as { cause?: unknown }).cause;
    const message =
      cause instanceof Error ? cause.message : e instanceof Error ? e.message : String(e);
    throw new BankSyncError("db", `Error de base de datos; no se escribió nada: ${message}`);
  }
}
