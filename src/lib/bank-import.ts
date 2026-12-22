// Importador web de formatos de banco: lógica pura (cuenta, plan con el motor compartido, vista previa,
// overrides y payload de escritura). La corren el servidor, el navegador (tipos) y `node --test`.
import { z } from "zod";
import type { AccountType } from "../db/schema.ts";
import { bankSheetSchema } from "./bank-formats/index.ts";
import type { BankFormat, BankFormatParseResult } from "./bank-formats/types.ts";
import { IMPORT_FILE_NAME_MAX, IMPORT_MAX_ROWS, nameKey } from "./import.ts";
import { BANK_FORMAT_IDS } from "./transaction-source.ts";
import type { BankFormatId } from "./transaction-source.ts";
import { UNCATEGORIZED_CATEGORY_NAME, buildCategorizer } from "./sync-engine/categorize.ts";
import type { CategoryRef, HistoryRow } from "./sync-engine/categorize.ts";
import { DEFAULT_SYNC_RULES } from "./sync-engine/default-rules.ts";
import { planSync } from "./sync-engine/engine.ts";
import type { ExistingTx, LinkedAccount, SyncAction, SyncPlan } from "./sync-engine/engine.ts";
import { DEFAULT_FX_BANDS } from "./sync-engine/fx.ts";
import type { FxHistory } from "./sync-engine/fx.ts";
import { nameTokens, suggestAccount } from "./sync-engine/text.ts";
import type { ExternalAccount } from "./sync-engine/types.ts";

export type BankImportAccountRow = {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  archived: boolean;
  linked: boolean;
};

export type AccountChoice =
  | { ok: true; account: BankImportAccountRow; via: "elegida" | "enlace" | "nombre"; warnings: string[] }
  | { ok: true; account: null; via: null; warnings: string[] }
  | { ok: false; error: string };

export type BankPreviewAction = "create" | "existing" | "link" | "transfer" | "review";
export const BANK_PREVIEW_ACTION_LABELS: Record<BankPreviewAction, string> = {
  create: "Nuevo",
  existing: "Ya existe",
  link: "Enlaza con movimiento existente",
  transfer: "Transferencia",
  review: "Revisar",
};
export const BANK_PREVIEW_ACTIONS: BankPreviewAction[] = [
  "create",
  "existing",
  "link",
  "transfer",
  "review",
];

export type BankImportPreviewRow = {
  externalId: string;
  line: number;
  date: string;
  direction: "in" | "out";
  amountMinor: number;
  balanceMinor: number | null;
  description: string;
  action: BankPreviewAction;
  adopted: boolean;
  reason: string;
  type: "income" | "expense" | null; // solo create
  category: { id: string | null; name: string; via: "historial" | "regla" | "respaldo" } | null; // solo create
};

export type BankImportPreview = {
  formatId: BankFormatId;
  formatLabel: string;
  ibanLast4: string;
  alias: string;
  currency: string;
  accountId: string | null;
  accountName: string | null;
  accountVia: "elegida" | "enlace" | "nombre" | null;
  movementsCount: number;
  rows: BankImportPreviewRow[]; // vacío si accountId === null
  counts: Record<BankPreviewAction, number> & { adopted: number };
  writes: { creates: number; links: number; conversions: number };
  warnings: string[];
};

type ParsedOk = Extract<BankFormatParseResult, { ok: true }>;

/* ----------------------------------------- Schemas ----------------------------------------- */

export const previewBankImportRequestSchema = z.strictObject({
  formatId: z.enum(BANK_FORMAT_IDS),
  fileName: z.string().trim().min(1).max(IMPORT_FILE_NAME_MAX),
  sheet: bankSheetSchema,
  accountId: z.uuid().nullable(),
});
export const confirmBankImportRequestSchema = previewBankImportRequestSchema.extend({
  accountId: z.uuid(),
  categoryOverrides: z
    .array(z.strictObject({ externalId: z.string().min(1).max(64), categoryId: z.uuid() }))
    .max(IMPORT_MAX_ROWS),
});
export type PreviewBankImportResult =
  | { ok: true; preview: BankImportPreview }
  | { ok: false; message: string };
export type ConfirmBankImportResult = { ok: true; message: string } | { ok: false; message: string };

/* ------------------------------------------ Cuenta ----------------------------------------- */

export function bankExternalAccount(
  format: BankFormat,
  account: { ibanLast4: string; currency: string; alias: string },
): ExternalAccount {
  return {
    ref: format.externalRef(account.ibanLast4),
    name: format.accountName({ alias: account.alias, ibanLast4: account.ibanLast4 }),
    kind: "checking",
    currency: account.currency,
  };
}

export function chooseBankImportAccount(input: {
  accounts: BankImportAccountRow[];
  external: ExternalAccount;
  requestedId: string | null;
}): AccountChoice {
  const { accounts, external, requestedId } = input;
  if (requestedId !== null) {
    const found = accounts.find((a) => a.id === requestedId);
    if (!found || found.archived) {
      return { ok: false, error: "Esa cuenta no existe o está archivada." };
    }
    if (found.currency !== external.currency) {
      return {
        ok: false,
        error: `La cuenta «${found.name}» es en ${found.currency} y el archivo está en ${external.currency}. Elige una cuenta en ${external.currency}.`,
      };
    }
    return { ok: true, account: found, via: "elegida", warnings: [] };
  }

  const warnings: string[] = [];
  const linked = accounts.find((a) => a.linked);
  if (linked) {
    if (!linked.archived && linked.currency === external.currency) {
      return { ok: true, account: linked, via: "enlace", warnings };
    }
    warnings.push(
      `La cuenta enlazada «${linked.name}» está archivada o es de otra moneda; elige otra.`,
    );
  }

  const suggested = suggestAccount(
    external,
    accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      archived: a.archived,
    })),
  );
  if (suggested) {
    const extTokens = new Set(nameTokens(external.name));
    const shares = nameTokens(suggested.name).some((t) => extTokens.has(t));
    const account = accounts.find((a) => a.id === suggested.id);
    if (shares && account) return { ok: true, account, via: "nombre", warnings };
  }
  return { ok: true, account: null, via: null, warnings };
}

/* ------------------------------------------- Plan ------------------------------------------ */

export function bankImportRange(movements: { date: string }[]): { from: string; to: string } {
  let from = movements[0].date;
  let to = movements[0].date;
  for (const m of movements) {
    if (m.date < from) from = m.date;
    if (m.date > to) to = m.date;
  }
  return { from, to };
}

export function planBankImport(input: {
  format: BankFormat;
  parsed: ParsedOk;
  account: BankImportAccountRow;
  existingExternalKeys: ReadonlySet<string>;
  windowTxs: ExistingTx[];
  categories: CategoryRef[];
  history: HistoryRow[];
  fxHistory?: FxHistory;
}): { plan: SyncPlan; warnings: string[] } {
  const { format, parsed, account } = input;
  const external = bankExternalAccount(format, parsed.account);
  const linked: LinkedAccount = {
    externalRef: external.ref,
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    external,
  };
  const items = parsed.movements.map((m) => ({
    account: linked,
    movement: {
      externalId: m.externalId,
      date: m.date,
      amountMinor: BigInt(m.amountMinor),
      direction: m.direction,
      description: m.description,
      status: "posted" as const,
    },
  }));
  const categorizer = buildCategorizer({
    categories: input.categories,
    history: input.history,
    rules: DEFAULT_SYNC_RULES,
  });
  const plan = planSync({
    range: bankImportRange(parsed.movements),
    includePending: false,
    items,
    existingExternalKeys: input.existingExternalKeys,
    windowTxs: input.windowTxs,
    fx: DEFAULT_FX_BANDS,
    fxHistory: input.fxHistory,
    providerLabel: format.label,
    providerId: format.providerId,
    categorize: (t, d) => categorizer.categorize(t, d),
  });
  return { plan, warnings: [...categorizer.warnings] };
}

/* ---------------------------------------- Vista previa ------------------------------------- */

function emptyCounts(): BankImportPreview["counts"] {
  return { create: 0, existing: 0, link: 0, transfer: 0, review: 0, adopted: 0 };
}

function baseFields(
  format: BankFormat,
  parsed: ParsedOk,
): Pick<
  BankImportPreview,
  "formatId" | "formatLabel" | "ibanLast4" | "alias" | "currency" | "movementsCount"
> {
  return {
    formatId: format.id,
    formatLabel: format.label,
    ibanLast4: parsed.account.ibanLast4,
    alias: parsed.account.alias,
    currency: parsed.account.currency,
    movementsCount: parsed.movements.length,
  };
}

export function bankPreviewWithoutAccount(
  format: BankFormat,
  parsed: ParsedOk,
  warnings: string[],
): BankImportPreview {
  return {
    ...baseFields(format, parsed),
    accountId: null,
    accountName: null,
    accountVia: null,
    rows: [],
    counts: emptyCounts(),
    writes: { creates: 0, links: 0, conversions: 0 },
    warnings,
  };
}

export function buildBankImportPreview(input: {
  format: BankFormat;
  parsed: ParsedOk;
  choice: Extract<AccountChoice, { ok: true; account: BankImportAccountRow }>;
  plan: SyncPlan;
  warnings: string[];
}): BankImportPreview {
  const { format, parsed, choice, plan } = input;
  const byId = new Map<string, SyncAction>();
  for (const a of plan.actions) {
    if (a.kind === "transfer") {
      byId.set(a.out.movement.externalId, a);
      byId.set(a.in.movement.externalId, a);
    } else {
      byId.set(a.item.movement.externalId, a);
    }
  }
  const counts = emptyCounts();
  const rows: BankImportPreviewRow[] = [];
  for (const m of parsed.movements) {
    const a = byId.get(m.externalId);
    if (!a) continue;
    let action: BankPreviewAction;
    let adopted = false;
    let type: BankImportPreviewRow["type"] = null;
    let category: BankImportPreviewRow["category"] = null;
    switch (a.kind) {
      case "create":
        action = "create";
        type = a.type;
        category = { id: a.category.categoryId, name: a.category.name, via: a.category.via };
        break;
      case "link:existing":
        action = "link";
        adopted = !!a.adopted;
        break;
      case "transfer":
      case "convert:transfer":
        action = "transfer";
        break;
      case "review":
        action = "review";
        break;
      default:
        action = "existing";
    }
    counts[action]++;
    if (adopted) counts.adopted++;
    rows.push({
      externalId: m.externalId,
      line: m.line,
      date: m.date,
      direction: m.direction,
      amountMinor: m.amountMinor,
      balanceMinor: m.balanceMinor,
      description: m.description,
      action,
      adopted,
      reason: a.reason,
      type,
      category,
    });
  }
  rows.sort((x, y) => x.line - y.line);
  return {
    ...baseFields(format, parsed),
    accountId: choice.account.id,
    accountName: choice.account.name,
    accountVia: choice.via,
    rows,
    counts,
    writes: {
      creates: plan.creates.length,
      links: plan.links.length,
      conversions: plan.conversions.length,
    },
    warnings: [...choice.warnings, ...input.warnings],
  };
}

/* ------------------------------------------ Escritura -------------------------------------- */

export type BankCreateRow = {
  type: "income" | "expense";
  amount_minor: number;
  occurred_at: string;
  note: string | null;
  external_id: string;
  category_id: string;
  new_category: boolean;
};
export type BankLinkRow = { transaction_id: string; amount_minor: number; external_id: string };
export type BankConversionRow = {
  transaction_id: string;
  account_id: string;
  type: "income" | "expense";
  amount_minor: number;
  new_amount_minor: number;
  new_direction: "in" | "out";
  external_id: string;
  group_id: string;
};
export type BankImportWrite = {
  creates: BankCreateRow[];
  links: BankLinkRow[];
  conversions: BankConversionRow[];
  newCategories: { id: string; name: string; kind: "income" | "expense" }[];
  rowCount: number;
};

export function buildBankImportWrite(input: {
  plan: SyncPlan;
  overrides: { externalId: string; categoryId: string }[];
  categories: CategoryRef[];
  newId: () => string;
}): { ok: true; write: BankImportWrite } | { ok: false; error: string } {
  const { plan, categories } = input;
  if (plan.transfers.length > 0) {
    throw new Error(
      "Plan con transferencias dentro del lote: no soportado en importación de archivo.",
    );
  }
  const overrides = new Map(input.overrides.map((o) => [o.externalId, o.categoryId]));
  const fallbackKey = nameKey(UNCATEGORIZED_CATEGORY_NAME);
  const newByKind = new Map<"income" | "expense", string>();
  const newCategories: BankImportWrite["newCategories"] = [];
  const creates: BankCreateRow[] = [];

  for (const c of plan.creates) {
    const base = {
      type: c.type,
      amount_minor: c.amountMinor,
      occurred_at: c.occurredAt,
      note: c.note,
      external_id: c.externalId,
    };
    const override = overrides.get(c.externalId);
    if (override !== undefined) {
      const cat = categories.find((k) => k.id === override);
      if (!cat || cat.archived || cat.kind !== c.type) {
        return {
          ok: false,
          error:
            "Una de las categorías elegidas ya no está disponible. Vuelve a cargar el archivo.",
        };
      }
      creates.push({ ...base, category_id: cat.id, new_category: false });
      continue;
    }
    if (c.category.categoryId !== null) {
      creates.push({ ...base, category_id: c.category.categoryId, new_category: false });
      continue;
    }
    const existing = categories.find((k) => k.kind === c.type && nameKey(k.name) === fallbackKey);
    if (existing) {
      if (existing.archived) {
        return {
          ok: false,
          error: `La categoría «${UNCATEGORIZED_CATEGORY_NAME}» de ${c.type === "expense" ? "gasto" : "ingreso"} está archivada. Restáurala en /categorias y vuelve a intentar.`,
        };
      }
      creates.push({ ...base, category_id: existing.id, new_category: false });
      continue;
    }
    let id = newByKind.get(c.type);
    if (!id) {
      id = input.newId();
      newByKind.set(c.type, id);
      newCategories.push({ id, name: UNCATEGORIZED_CATEGORY_NAME, kind: c.type });
    }
    creates.push({ ...base, category_id: id, new_category: true });
  }

  const links: BankLinkRow[] = plan.links.map((l) => ({
    transaction_id: l.transactionId,
    amount_minor: l.amountMinor,
    external_id: l.externalId,
  }));
  const conversions: BankConversionRow[] = plan.conversions.map((c) => ({
    transaction_id: c.existing.transactionId,
    account_id: c.existing.accountId,
    type: c.existing.type,
    amount_minor: c.existing.amountMinor,
    new_amount_minor: c.newLeg.amountMinor,
    new_direction: c.newDirection,
    external_id: c.newLeg.externalId,
    group_id: input.newId(),
  }));
  return {
    ok: true,
    write: {
      creates,
      links,
      conversions,
      newCategories,
      rowCount: creates.length + conversions.length,
    },
  };
}
