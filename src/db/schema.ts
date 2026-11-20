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
  jsonb,
  pgEnum,
  pgTable,
  text,
  time,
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
export const receiptPaymentMethod = pgEnum("receipt_payment_method", [
  "card",
  "cash",
  "other",
]);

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
    // #89: fila convertida en transferencia desde la app ("Convertir en transferencia"). La pata creada por la
    // conversión (modo b) queda en null. Ver docs/architecture.md#movimientos.
    appConvertedAt: timestamp("app_converted_at", { withTimezone: true }),
    type: transactionType("type").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    occurredAt: date("occurred_at", { mode: "string" }).notNull(),
    note: text("note"),
    transferGroupId: uuid("transfer_group_id"),
    transferDirection: transferDirection("transfer_direction"),
    // #110: grupo de reverso = 1 gasto + 1..N devoluciones (ingresos) de la misma cuenta. Ver docs/architecture.md#reversos-y-devoluciones.
    reversalGroupId: uuid("reversal_group_id"),
    // #118: fila de banco (con external_id) confirmada como duplicado de otra. Fuera de totales, saldos y listados;
    // bank-sync la sigue viendo por external_id para no recrearla. Sin FK a propósito (ver docs/architecture.md#duplicados-118).
    duplicateOf: uuid("duplicate_of"),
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
    // #94: propuesta de categoría (Codex CLI, scripts locales). Nunca se aplica sola.
    suggestedCategoryId: uuid("suggested_category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    suggestionConfidence: text("suggestion_confidence"),
    suggestionReason: text("suggestion_reason"),
    suggestionFlag: text("suggestion_flag"),
    suggestedAt: timestamp("suggested_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check("transactions_amount_minor_positive", sql`${t.amountMinor} > 0`),
    check(
      "transactions_transfer_consistency",
      sql`(${t.type} = 'transfer' and ${t.transferGroupId} is not null and ${t.categoryId} is null and ${t.transferDirection} is not null) or (${t.type} <> 'transfer' and ${t.transferGroupId} is null and ${t.transferDirection} is null)`,
    ),
    check(
      "transactions_suggestion_confidence_check",
      sql`${t.suggestionConfidence} is null or ${t.suggestionConfidence} in ('high', 'medium', 'low')`,
    ),
    check(
      "transactions_suggestion_reason_length",
      sql`${t.suggestionReason} is null or char_length(${t.suggestionReason}) <= 160`,
    ),
    check(
      "transactions_suggestion_flag_check",
      sql`${t.suggestionFlag} is null or ${t.suggestionFlag} = 'own_transfer'`,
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
    check(
      "transactions_app_conversion_type_check",
      sql`${t.appConvertedAt} is null or ${t.type} = 'transfer'`,
    ),
    check(
      "transactions_duplicate_check",
      sql`${t.duplicateOf} is null or (${t.type} in ('income', 'expense') and ${t.reversalGroupId} is null and ${t.duplicateOf} <> ${t.id})`,
    ),
    check(
      "transactions_reversal_type_check",
      sql`${t.reversalGroupId} is null or ${t.type} in ('income', 'expense')`,
    ),
    // Exactamente un gasto por grupo de reverso.
    uniqueIndex("transactions_reversal_expense_uq")
      .on(t.reversalGroupId)
      .where(sql`${t.reversalGroupId} is not null and ${t.type} = 'expense'`),
    // Búsqueda de las filas de un grupo (Σ devoluciones, gasto del grupo). Parcial: solo filas con grupo.
    index("transactions_reversal_group_idx")
      .on(t.reversalGroupId)
      .where(sql`${t.reversalGroupId} is not null`),
  ],
);

// #110: propuesta de reverso descartada (por par). Se borra con cualquiera de los dos movimientos.
export const reversalDismissals = pgTable(
  "reversal_dismissals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    incomeId: uuid("income_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("reversal_dismissals_user_pair_uq").on(t.userId, t.expenseId, t.incomeId)],
);

// #118: grupo de posibles duplicados descartado («No es duplicado»). Clave = sha1 de los ids ordenados.
export const duplicateDismissals = pgTable(
  "duplicate_dismissals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    groupKey: text("group_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("duplicate_dismissals_user_key_uq").on(t.userId, t.groupKey),
    check("duplicate_dismissals_key_format", sql`${t.groupKey} ~ '^[0-9a-f]{40}$'`),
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

// Saldo real que informó el banco (o el usuario) para una cuenta en una fecha. Uno por (cuenta, día, fuente).
export const accountBalanceSnapshots = pgTable(
  "account_balance_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    asOf: date("as_of", { mode: "string" }).notNull(),
    balanceMinor: bigint("balance_minor", { mode: "number" }).notNull(), // signo moneytor: deuda de tarjeta negativa
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("account_balance_snapshots_account_as_of_source_uq").on(
      t.accountId,
      t.asOf,
      t.source,
    ),
    check(
      "account_balance_snapshots_source_check",
      sql`${t.source} ~ '^(manual|bank-sync:[a-z0-9-]+|import:[a-z0-9-]+)$'`,
    ),
  ],
);

// #119: ajuste de valorización (rentabilidad) de una cuenta de inversión. Cuenta en el saldo, nunca en
// ingresos/gastos/presupuestos (tabla aparte de transactions a propósito). Signo: + ganancia, − pérdida.
export const accountValuations = pgTable(
  "account_valuations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    occurredAt: date("occurred_at", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("account_valuations_amount_minor_nonzero", sql`${t.amountMinor} <> 0`),
    index("account_valuations_user_account_occurred_idx").on(t.userId, t.accountId, t.occurredAt),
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

// Ticket de compra importado por `receipts-sync` (docs/receipts.md). Deshacer la importación lo borra en cascada.
export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    merchant: text("merchant").notNull(),
    externalId: text("external_id").notNull(),
    storeCode: text("store_code").notNull(),
    purchasedOn: date("purchased_on", { mode: "string" }).notNull(),
    purchasedTime: time("purchased_time"),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    paymentMethod: receiptPaymentMethod("payment_method").notNull(),
    transactionId: uuid("transaction_id").references(() => transactions.id, {
      onDelete: "set null",
    }),
    // Tasa implícita del enlace en otra moneda: unidades mayores de la moneda de la cuenta por
    // 1 unidad mayor de la moneda del ticket, × 10^6. null = enlace exacto o sin enlace.
    fxRateMicro: bigint("fx_rate_micro", { mode: "number" }),
    importId: uuid("import_id").references(() => imports.id, {
      onDelete: "cascade",
    }),
    ...timestamps,
  },
  (t) => [
    check("receipts_total_minor_positive", sql`${t.totalMinor} > 0`),
    check("receipts_currency_iso4217", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("receipts_merchant_format", sql`${t.merchant} ~ '^[a-z0-9-]{2,30}$'`),
    check("receipts_fx_rate_micro_positive", sql`${t.fxRateMicro} is null or ${t.fxRateMicro} > 0`),
    // Idempotencia de `receipts-sync`.
    uniqueIndex("receipts_user_merchant_external_id_uq").on(
      t.userId,
      t.merchant,
      t.externalId,
    ),
    // Un movimiento tiene a lo sumo un ticket; también sirve al join desde `/movimientos`.
    uniqueIndex("receipts_transaction_id_uq")
      .on(t.transactionId)
      .where(sql`${t.transactionId} is not null`),
    index("receipts_user_purchased_on_idx").on(t.userId, t.purchasedOn),
    // Mismo patrón que `transactions_import_id_idx`.
    index("receipts_import_id_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);

export const receiptItems = pgTable(
  "receipt_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Redundante con el ticket a propósito, para que toda query filtre por `user_id`.
    userId: userId(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id, { onDelete: "cascade" }),
    lineNo: integer("line_no").notNull(),
    description: text("description").notNull(),
    productKey: text("product_key").notNull(),
    quantity: integer("quantity").notNull(),
    weightG: integer("weight_g"),
    unitPriceMinor: bigint("unit_price_minor", { mode: "number" }),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
    vatRateBp: integer("vat_rate_bp"),
  },
  (t) => [
    check("receipt_items_line_no_positive", sql`${t.lineNo} > 0`),
    check("receipt_items_quantity_positive", sql`${t.quantity} > 0`),
    check(
      "receipt_items_weight_g_positive",
      sql`${t.weightG} is null or ${t.weightG} > 0`,
    ),
    check("receipt_items_total_minor_positive", sql`${t.totalMinor} > 0`),
    uniqueIndex("receipt_items_receipt_line_uq").on(t.receiptId, t.lineNo),
    index("receipt_items_user_product_key_idx").on(t.userId, t.productKey),
  ],
);

// #115: movimientos que bank-sync dejó en `review`, para resolverlos en /movimientos/por-revisar.
export const syncReviews = pgTable(
  "sync_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    occurredAt: date("occurred_at", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    description: text("description").notNull(),
    entryType: text("entry_type").notNull(), // 'income' | 'expense'
    direction: text("direction").notNull(), // 'in' | 'out'
    reasonCode: text("reason_code").notNull(),
    reasonText: text("reason_text").notNull(),
    candidateIds: jsonb("candidate_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: text("resolution"), // 'created' | 'linked' | 'converted' | 'dismissed'
    resolutionNote: text("resolution_note"),
    ...timestamps,
  },
  (t) => [
    check("sync_reviews_amount_minor_positive", sql`${t.amountMinor} > 0`),
    check("sync_reviews_currency_iso4217", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "sync_reviews_entry_direction_check",
      sql`(${t.entryType} = 'expense' and ${t.direction} = 'out') or (${t.entryType} = 'income' and ${t.direction} = 'in')`,
    ),
    check("sync_reviews_reason_code_format", sql`${t.reasonCode} ~ '^[a-z_]{1,40}$'`),
    check(
      "sync_reviews_text_length",
      sql`char_length(${t.description}) <= 500 and char_length(${t.reasonText}) <= 500`,
    ),
    check(
      "sync_reviews_candidates_check",
      sql`case when jsonb_typeof(${t.candidateIds}) = 'array' then jsonb_array_length(${t.candidateIds}) <= 10 else false end`,
    ),
    check(
      "sync_reviews_resolution_check",
      sql`(${t.resolvedAt} is null and ${t.resolution} is null) or (${t.resolvedAt} is not null and ${t.resolution} in ('created', 'linked', 'converted', 'dismissed'))`,
    ),
    check(
      "sync_reviews_resolution_note_length",
      sql`${t.resolutionNote} is null or char_length(${t.resolutionNote}) <= 200`,
    ),
    // Idempotencia del upsert de bank-sync.
    uniqueIndex("sync_reviews_user_account_external_id_uq").on(t.userId, t.accountId, t.externalId),
    // Abiertas por usuario: conteo del dashboard y listado de la bandeja.
    index("sync_reviews_user_open_idx")
      .on(t.userId, t.occurredAt)
      .where(sql`${t.resolvedAt} is null`),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type ReversalDismissal = typeof reversalDismissals.$inferSelect;
export type DuplicateDismissal = typeof duplicateDismissals.$inferSelect;
export type AccountLink = typeof accountLinks.$inferSelect;
export type SyncReview = typeof syncReviews.$inferSelect;
export type AccountBalanceSnapshot = typeof accountBalanceSnapshots.$inferSelect;
export type AccountValuation = typeof accountValuations.$inferSelect;
export type ImportRecord = typeof imports.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type NewBudget = typeof budgets.$inferInsert;
export type Receipt = typeof receipts.$inferSelect;
export type NewReceipt = typeof receipts.$inferInsert;
export type ReceiptItem = typeof receiptItems.$inferSelect;
export type NewReceiptItem = typeof receiptItems.$inferInsert;
export type AccountType = (typeof accountType.enumValues)[number];
export type CategoryKind = (typeof categoryKind.enumValues)[number];
export type TransactionType = (typeof transactionType.enumValues)[number];
export type BudgetPeriod = (typeof budgetPeriod.enumValues)[number];
export type TransferDirection = (typeof transferDirection.enumValues)[number];
