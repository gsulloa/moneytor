// TODAS las consultas del script viven aquí y TODAS reciben `userId` (salvo findUserIdByEmail,
// que lo resuelve). El `userId` sale únicamente de --email; nunca del proveedor ni de stdin.
import { and, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import {
  accountLinks,
  accounts,
  categories,
  imports,
  transactions,
  type AccountType,
} from "../../../src/db/schema.ts";
import type { AccountInput } from "../../../src/lib/accounts.ts";
import { BANK_SYNC_SOURCE_PREFIX } from "../../../src/lib/transaction-source.ts";
import type { CategoryRef, EntryKind, HistoryRow } from "./categorize.ts";
import type { ScriptDb } from "./db.ts";
import type { ExistingTx } from "./engine.ts";
import { BankSyncError } from "./errors.ts";
import type { ProviderId } from "./provider.ts";
import { fxHistorySql } from "../../../src/db/fx-history-sql.ts";
import { mapFxHistoryRow } from "./fx.ts";
import type { FxHistory } from "./fx.ts";

const BANK_SYNC_LIKE = `${BANK_SYNC_SOURCE_PREFIX}%`;

/** Q1. Resuelve el usuario por email. 0 filas → null; 2 → error. */
export async function findUserIdByEmail(db: ScriptDb, email: string): Promise<string | null> {
  const rows = await db.execute<{ id: string }>(
    sql`select id from neon_auth."user" where lower(email) = lower(${email}) limit 2`,
  );
  if (rows.length === 0) return null;
  if (rows.length > 1) {
    throw new BankSyncError("user_not_found", "Hay más de un usuario con ese email.");
  }
  return String(rows[0].id);
}

/** Q2. Cuentas del usuario. */
export async function listUserAccounts(
  db: ScriptDb,
  userId: string,
): Promise<{ id: string; name: string; type: AccountType; currency: string; archived: boolean }[]> {
  const rows = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      currency: accounts.currency,
      archivedAt: accounts.archivedAt,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type,
    currency: r.currency,
    archived: r.archivedAt !== null,
  }));
}

export type AccountLinkRow = {
  externalRef: string;
  accountId: string;
  accountName: string;
  currency: string;
  archived: boolean;
};

/** Q3. Enlaces del proveedor. El join filtra por user_id: un enlace a una cuenta ajena no aparece. */
export async function listAccountLinks(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
): Promise<AccountLinkRow[]> {
  const rows = await db
    .select({
      externalRef: accountLinks.externalRef,
      accountId: accounts.id,
      accountName: accounts.name,
      currency: accounts.currency,
      archivedAt: accounts.archivedAt,
    })
    .from(accountLinks)
    .innerJoin(accounts, and(eq(accounts.id, accountLinks.accountId), eq(accounts.userId, userId)))
    .where(and(eq(accountLinks.userId, userId), eq(accountLinks.provider, provider)));
  return rows.map((r) => ({
    externalRef: r.externalRef,
    accountId: r.accountId,
    accountName: r.accountName,
    currency: r.currency,
    archived: r.archivedAt !== null,
  }));
}

/** Q8 (--link/--relink). Todos los enlaces del usuario (todos los proveedores), solo a cuentas suyas. */
export async function listAllUserAccountLinks(
  db: ScriptDb,
  userId: string,
): Promise<{ provider: string; externalRef: string; accountId: string }[]> {
  return db
    .select({
      provider: accountLinks.provider,
      externalRef: accountLinks.externalRef,
      accountId: accountLinks.accountId,
    })
    .from(accountLinks)
    .innerJoin(accounts, and(eq(accounts.id, accountLinks.accountId), eq(accounts.userId, userId)))
    .where(eq(accountLinks.userId, userId));
}

/** Q4. Categorías del usuario. */
export async function listUserCategories(db: ScriptDb, userId: string): Promise<CategoryRef[]> {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      archivedAt: categories.archivedAt,
    })
    .from(categories)
    .where(eq(categories.userId, userId));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    archived: r.archivedAt !== null,
  }));
}

/** Q5. Historial agregado en SQL: nota + tipo + categoría activa. */
export async function listCategoryHistory(db: ScriptDb, userId: string): Promise<HistoryRow[]> {
  const rows = await db
    .select({
      note: transactions.note,
      type: transactions.type,
      categoryId: transactions.categoryId,
      count: sql<number>`count(*)::int`,
      lastAt: sql<string>`max(${transactions.occurredAt})::text`,
    })
    .from(transactions)
    .innerJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.userId, userId),
        isNull(categories.archivedAt),
      ),
    )
    .where(
      and(
        eq(transactions.userId, userId),
        inArray(transactions.type, ["income", "expense"]),
        isNotNull(transactions.note),
      ),
    )
    .groupBy(transactions.note, transactions.type, transactions.categoryId);
  const out: HistoryRow[] = [];
  for (const r of rows) {
    if (r.note === null || r.categoryId === null) continue;
    out.push({
      note: r.note,
      type: r.type as EntryKind,
      categoryId: r.categoryId,
      count: Number(r.count),
      lastAt: r.lastAt,
    });
  }
  return out;
}

const ID_BATCH = 1000;

/**
 * Q6. Claves `${accountId}|${externalId}` que ya existen. Incluye a propósito las filas marcadas como
 * duplicado (#118): así no se recrean.
 */
export async function findExistingExternalKeys(
  db: ScriptDb,
  userId: string,
  accountIds: string[],
  externalIds: string[],
): Promise<Set<string>> {
  const keys = new Set<string>();
  const accs = [...new Set(accountIds)];
  const exts = [...new Set(externalIds)];
  if (accs.length === 0 || exts.length === 0) return keys;
  for (let i = 0; i < exts.length; i += ID_BATCH) {
    const rows = await db
      .select({ accountId: transactions.accountId, externalId: transactions.externalId })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          inArray(transactions.accountId, accs),
          inArray(transactions.externalId, exts.slice(i, i + ID_BATCH)),
        ),
      );
    for (const r of rows) keys.add(`${r.accountId}|${r.externalId}`);
  }
  return keys;
}

/** Q9. Fecha (YYYY-MM-DD) del último movimiento de esas cuentas con alguno de esos orígenes; null si no hay. */
export async function findLastImportedDate(
  db: ScriptDb,
  userId: string,
  accountIds: string[],
  sources: string[],
): Promise<string | null> {
  const accs = [...new Set(accountIds)];
  const srcs = [...new Set(sources)];
  if (accs.length === 0 || srcs.length === 0) return null;
  const rows = await db
    .select({ last: sql<string | null>`max(${transactions.occurredAt})::text` })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        inArray(transactions.accountId, accs),
        inArray(transactions.source, srcs),
        isNull(transactions.duplicateOf),
      ),
    );
  return rows[0]?.last ?? null;
}

/** Q7. Movimientos de TODAS las cuentas del usuario en [from, to] (el llamador pasa `windowTxsRange(range)`). */
export async function listWindowTransactions(
  db: ScriptDb,
  userId: string,
  from: string,
  to: string,
): Promise<ExistingTx[]> {
  const rows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      accountCurrency: accounts.currency,
      accountType: accounts.type,
      type: transactions.type,
      transferDirection: transactions.transferDirection,
      amountMinor: transactions.amountMinor,
      occurredAt: transactions.occurredAt,
      externalId: transactions.externalId,
      source: transactions.source,
      note: transactions.note,
      // Creado por bank-sync = source de bank-sync Y cuelga de una importación de bank-sync
      // (`link:existing` también escribe source en movimientos manuales/Excel).
      reversed: sql<boolean>`${transactions.reversalGroupId} is not null`,
      createdByBankSync: sql<boolean>`coalesce(${transactions.source} like ${BANK_SYNC_LIKE} and ${imports.fileName} like ${BANK_SYNC_LIKE}, false)`,
    })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.userId, userId)))
    .leftJoin(imports, and(eq(imports.id, transactions.importId), eq(imports.userId, userId)))
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.duplicateOf),
        gte(transactions.occurredAt, from),
        lte(transactions.occurredAt, to),
      ),
    );
  return rows.map((r) => ({
    ...r,
    amountMinor: Number(r.amountMinor),
    createdByBankSync: r.createdByBankSync === true,
    reversed: r.reversed === true,
  }));
}

/** Q7b. Mediana por par de las transferencias entre monedas del usuario con salida en [since, until]. */
export async function listFxHistory(
  db: ScriptDb,
  userId: string,
  since: string,
  until: string,
): Promise<FxHistory> {
  const rows = await db.execute<Record<string, unknown>>(fxHistorySql(userId, since, until));
  return rows.flatMap((r) => {
    const e = mapFxHistoryRow(r);
    return e ? [e] : [];
  });
}

/**
 * W0 (--link). Valida en la misma sentencia que la cuenta es del usuario y está activa.
 * El upsert solo puede tocar la fila con el mismo user_id (es parte de la clave).
 */
export async function upsertAccountLink(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  externalRef: string,
  accountId: string,
): Promise<boolean> {
  const rows = await db.execute(sql`
    insert into account_links (user_id, account_id, provider, external_ref)
    select ${userId}::uuid, a.id, ${provider}::text, ${externalRef}::text
    from accounts a
    where a.id = ${accountId}::uuid and a.user_id = ${userId}::uuid and a.archived_at is null
    on conflict (user_id, provider, external_ref) do update set account_id = excluded.account_id
    returning id`);
  return rows.length > 0;
}

/**
 * W0b (--link/--relink, "Crear cuenta nueva"). Cuenta + enlace en una transacción, para el userId
 * de --email. Mismas columnas que `src/server/accounts.ts → insertAccountQuery`.
 */
export async function createAccountWithLink(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  externalRef: string,
  input: AccountInput,
): Promise<{ accountId: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({
        userId,
        name: input.name,
        type: input.type,
        currency: input.currency,
        initialBalanceMinor: input.initialBalanceMinor,
      })
      .returning({ id: accounts.id });
    await tx
      .insert(accountLinks)
      .values({ userId, accountId: row.id, provider, externalRef })
      .onConflictDoUpdate({
        target: [accountLinks.userId, accountLinks.provider, accountLinks.externalRef],
        set: { accountId: row.id },
      });
    return { accountId: row.id };
  });
}
