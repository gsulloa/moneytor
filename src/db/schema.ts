// Modelo documentado en docs/architecture.md.
// Montos en unidades menores (bigint en la DB, number en TS). Fechas "YYYY-MM-DD".
// `neon_auth.user` vive en `neon-auth.ts` a propósito (no re-exportar).
import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { neonAuthUser } from "./neon-auth";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => neonAuthUser.id, { onDelete: "cascade" });

export const accountType = pgEnum("account_type", [
  "bank",
  "credit_card",
  "cash",
  "wallet",
  "other",
]);
export const categoryKind = pgEnum("category_kind", ["income", "expense"]);
export const transactionType = pgEnum("transaction_type", [
  "income",
  "expense",
  "transfer",
]);
export const transferDirection = pgEnum("transfer_direction", ["out", "in"]);
export const budgetPeriod = pgEnum("budget_period", ["weekly", "monthly"]);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    name: text("name").notNull(),
    type: accountType("type").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    initialBalanceMinor: bigint("initial_balance_minor", { mode: "number" })
      .notNull()
      .default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [check("accounts_currency_iso4217", sql`${t.currency} ~ '^[A-Z]{3}$'`)],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    name: text("name").notNull(),
    kind: categoryKind("kind").notNull(),
    color: text("color"),
    icon: text("icon"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Único por usuario+tipo, sin distinguir mayúsculas e incluyendo archivadas.
    // También hace idempotente el seed (`on conflict do nothing`).
    uniqueIndex("categories_user_kind_name_uq").on(t.userId, t.kind, sql`lower(${t.name})`),
  ],
);

// Una importación desde Excel/CSV. Borrarla elimina en cascada los movimientos con su `import_id`
// (ambas patas de cada transferencia llevan el mismo `import_id`).
export const imports = pgTable(
  "imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    fileName: text("file_name").notNull(),
    rowCount: integer("row_count").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("imports_row_count_positive", sql`${t.rowCount} > 0`),
    index("imports_user_created_at_idx").on(t.userId, t.createdAt),
  ],
);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "no action" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "no action",
    }),
    type: transactionType("type").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    occurredAt: date("occurred_at", { mode: "string" }).notNull(),
    note: text("note"),
    transferGroupId: uuid("transfer_group_id"),
    transferDirection: transferDirection("transfer_direction"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "cascade" }),
    // bank-sync (scripts locales): id del banco y origen (`bank-sync:<proveedor>`; null = manual).
    externalId: text("external_id"),
    source: text("source"),
    // D9 (bank-sync): estado previo de una pata suelta que una corrida posterior convirtió en transferencia.
    // "Deshacer importación" de esa corrida la restaura (ver src/server/imports.ts).
    convertedByImportId: uuid("converted_by_import_id").references(() => imports.id, {
      onDelete: "set null",
    }),
    preConversionCategoryId: uuid("pre_conversion_category_id").references(() => categories.id, {
      onDelete: "no action",
    }),
    ...timestamps,
  },
  (t) => [
    check("transactions_amount_minor_positive", sql`${t.amountMinor} > 0`),
    check(
      "transactions_transfer_consistency",
      sql`(${t.type} = 'transfer' and ${t.transferGroupId} is not null and ${t.categoryId} is null and ${t.transferDirection} is not null) or (${t.type} <> 'transfer' and ${t.transferGroupId} is null and ${t.transferDirection} is null)`,
    ),
    index("transactions_user_occurred_at_idx").on(t.userId, t.occurredAt),
    index("transactions_user_account_idx").on(t.userId, t.accountId),
    // Parcial: hace barato el DELETE ... CASCADE de una importación sin ocupar espacio para movimientos manuales.
    index("transactions_import_id_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("transactions_converted_by_import_id_idx")
      .on(t.convertedByImportId)
      .where(sql`${t.convertedByImportId} is not null`),
    // Máx. una salida y una entrada por grupo; la columna líder sirve para buscar el par.
    uniqueIndex("transactions_transfer_group_direction_uq").on(
      t.transferGroupId,
      t.transferDirection,
    ),
    // Garantía final contra duplicados de bank-sync, incluso con dos corridas en paralelo.
    uniqueIndex("transactions_user_account_external_id_uq")
      .on(t.userId, t.accountId, t.externalId)
      .where(sql`${t.externalId} is not null`),
  ],
);

// Enlace entre una cuenta externa de un proveedor de bank-sync y una cuenta de moneytor.
export const accountLinks = pgTable(
  "account_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalRef: text("external_ref").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("account_links_user_provider_ref_uq").on(t.userId, t.provider, t.externalRef),
  ],
);

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "no action" }),
    period: budgetPeriod("period").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    ...timestamps,
  },
  (t) => [
    check("budgets_amount_minor_positive", sql`${t.amountMinor} > 0`),
    check("budgets_currency_iso4217", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    // Un presupuesto por categoría+periodo+moneda (permite semanal y mensual a la vez).
    uniqueIndex("budgets_user_category_period_currency_uq").on(
      t.userId,
      t.categoryId,
      t.period,
      t.currency,
    ),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type AccountLink = typeof accountLinks.$inferSelect;
export type ImportRecord = typeof imports.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type NewBudget = typeof budgets.$inferInsert;
export type AccountType = (typeof accountType.enumValues)[number];
export type CategoryKind = (typeof categoryKind.enumValues)[number];
export type TransactionType = (typeof transactionType.enumValues)[number];
export type BudgetPeriod = (typeof budgetPeriod.enumValues)[number];
export type TransferDirection = (typeof transferDirection.enumValues)[number];
