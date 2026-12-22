// #115: bandeja «Por revisar». Lógica pura (node --test); imports relativos con .ts porque la usan los scripts.
import { z } from "zod";
import { REVIEW_CODES, VALIDATION_REVIEW_CODES } from "./sync-engine/engine.ts";
import type { ReviewCode, SyncPlan } from "./sync-engine/engine.ts";
import type { ConversionFailureReason } from "./transfer-conversion.ts";
import { TRANSACTION_NOTE_MAX, isValidIsoDate, transactionIdSchema } from "./transactions.ts";
import type { EntryType } from "./transactions.ts";

export const REVIEWS_PATH = "/movimientos/por-revisar";
export const REVIEW_PAGE_SIZE = 50;
export const REVIEW_CANDIDATES_MAX = 10;
export const REVIEW_TEXT_MAX = TRANSACTION_NOTE_MAX; // 500
export const REVIEW_DISMISS_NOTE_MAX = 200;
export const REVIEW_RESOLUTIONS = ["created", "linked", "converted", "dismissed"] as const;
export type ReviewResolution = (typeof REVIEW_RESOLUTIONS)[number];

export const REVIEW_REASON_LABELS: Record<ReviewCode, string> = {
  invalid_amount: "Monto inválido",
  out_of_range: "Fuera del rango",
  missing_id: "Sin identificador",
  invalid_direction: "Dirección inválida",
  invalid_status: "Estado inválido",
  duplicate_in_batch: "Repetido en el lote",
  provider_flag: "Marcado por el banco",
  link_ambiguous: "Varios movimientos calzan",
  link_contested: "Varios del banco calzan con uno",
  adopt_ambiguous: "Varios ya guardados por otro origen",
  adopt_contested: "Varios del banco calzan con uno guardado",
  transfer_ambiguous: "Transferencia ambigua",
  counterpart_ambiguous: "Varias contrapartes posibles",
  counterpart_manual: "Otra pata manual o de archivo",
  counterpart_contested: "Contraparte disputada",
  own_transfer_unmatched: "Traspaso propio sin contraparte",
};

/** Etiqueta es-CL del motivo; un código desconocido se muestra como «Por revisar». */
export function reviewReasonLabel(code: string): string {
  return (REVIEW_CODES as readonly string[]).includes(code)
    ? REVIEW_REASON_LABELS[code as ReviewCode]
    : "Por revisar";
}

export type ReviewRowInput = {
  accountId: string;
  externalId: string;
  occurredAt: string;
  amountMinor: number;
  currency: string;
  description: string;
  entryType: EntryType;
  direction: "in" | "out";
  reasonCode: ReviewCode;
  reasonText: string;
  candidateIds: string[];
};

export function reviewKey(accountId: string, externalId: string): string {
  return `${accountId}|${externalId}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reviews persistibles del plan: sin códigos de validación, con monto/fecha/id válidos, sin claves repetidas (gana la primera). */
export function reviewRowsFromPlan(plan: Pick<SyncPlan, "actions">): ReviewRowInput[] {
  const rows: ReviewRowInput[] = [];
  const seen = new Set<string>();
  for (const a of plan.actions) {
    if (a.kind !== "review") continue;
    if ((VALIDATION_REVIEW_CODES as readonly string[]).includes(a.code)) continue;
    const { item } = a;
    const m = item.movement;
    if (!Number.isSafeInteger(item.amountMinor) || item.amountMinor <= 0) continue;
    if (!isValidIsoDate(m.date)) continue;
    if (!m.externalId) continue;
    if (m.direction !== "in" && m.direction !== "out") continue;
    const key = reviewKey(item.account.accountId, m.externalId);
    if (seen.has(key)) continue;
    seen.add(key);
    const candidateIds = [...new Set(a.candidateIds)]
      .filter((id) => UUID_RE.test(id))
      .slice(0, REVIEW_CANDIDATES_MAX);
    rows.push({
      accountId: item.account.accountId,
      externalId: m.externalId,
      occurredAt: m.date,
      amountMinor: item.amountMinor,
      currency: item.account.currency,
      description: m.description.trim().slice(0, REVIEW_TEXT_MAX),
      entryType: m.direction === "out" ? "expense" : "income",
      direction: m.direction,
      reasonCode: a.code,
      reasonText: a.reason.slice(0, REVIEW_TEXT_MAX),
      candidateIds,
    });
  }
  return rows;
}

type KeyedItem = { account: { accountId: string }; movement: { externalId: string } };

/** Claves `${accountId}|${externalId}` escritas o enlazadas por el plan, para autoresolver. */
export function autoResolutionsFromPlan(plan: Pick<SyncPlan, "actions">): {
  created: string[];
  linked: string[];
} {
  const created = new Set<string>();
  const linked = new Set<string>();
  const add = (set: Set<string>, item: KeyedItem) => {
    if (item.movement.externalId === "") return;
    set.add(reviewKey(item.account.accountId, item.movement.externalId));
  };
  for (const a of plan.actions) {
    switch (a.kind) {
      case "create":
      case "convert:transfer":
        add(created, a.item);
        break;
      case "transfer":
        add(created, a.out);
        add(created, a.in);
        break;
      case "link:existing":
      case "skip:existing":
        add(linked, a.item);
        break;
      default:
        break;
    }
  }
  return { created: [...created].sort(), linked: [...linked].sort() };
}

export type StoredReview = ReviewRowInput & {
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolution: ReviewResolution | null;
  resolutionNote: string | null;
};

/** Espejo del upsert SQL de bank-sync (no se usa en runtime). */
export function mergeReview(
  existing: StoredReview | null,
  incoming: ReviewRowInput,
  now: string,
): StoredReview {
  if (!existing) {
    return {
      ...incoming,
      firstSeenAt: now,
      lastSeenAt: now,
      resolvedAt: null,
      resolution: null,
      resolutionNote: null,
    };
  }
  const dismissed = existing.resolution === "dismissed";
  return {
    ...existing,
    ...incoming,
    lastSeenAt: now,
    resolvedAt: dismissed ? existing.resolvedAt : null,
    resolution: dismissed ? existing.resolution : null,
    resolutionNote: dismissed ? existing.resolutionNote : null,
  };
}

/** Espejo de la autoresolución SQL: solo filas abiertas. */
export function applyAutoResolution(
  row: StoredReview,
  resolution: "created" | "linked",
  now: string,
): StoredReview {
  if (row.resolvedAt !== null) return row;
  return { ...row, resolvedAt: now, resolution };
}

export type ReviewRef = {
  accountId: string;
  currency: string;
  amountMinor: number;
  entryType: EntryType;
};
export type CandidateRef = {
  type: "income" | "expense" | "transfer";
  reversed: boolean;
  accountId: string;
  currency: string;
  amountMinor: number;
};

/** Espejo del guard de `convertCreateSql` con revisión. */
export function isConvertibleCandidate(review: ReviewRef, c: CandidateRef): boolean {
  if (c.type !== "income" && c.type !== "expense") return false;
  if (c.type === review.entryType) return false;
  if (c.reversed) return false;
  if (c.accountId === review.accountId) return false;
  return c.currency !== review.currency || c.amountMinor === review.amountMinor;
}

const DUPLICATE_HINT_CODES: readonly string[] = [
  "link_ambiguous",
  "link_contested",
  "adopt_ambiguous",
  "adopt_contested",
];
const DUPLICATE_HINT =
  "Este movimiento ya podría estar en moneytor (mira los candidatos). Crear otro puede duplicarlo: si ya está, descártalo y borra el sobrante en Movimientos.";

/** Aviso para códigos donde crear otro movimiento probablemente duplica. */
export function reviewDuplicateHint(code: string): string | null {
  return DUPLICATE_HINT_CODES.includes(code) ? DUPLICATE_HINT : null;
}

export const reviewIdSchema = z.uuid({ error: "Revisión inválida." });
export const resolveReviewInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("transfer_candidate"),
    reviewId: reviewIdSchema,
    candidateId: transactionIdSchema,
  }),
  z.strictObject({
    action: z.literal("transfer_account"),
    reviewId: reviewIdSchema,
    accountId: z.uuid({ error: "Elige una cuenta." }),
    amount: z.string().trim().max(30, { error: "Monto inválido." }).optional(),
  }),
  z.strictObject({
    action: z.literal("entry"),
    reviewId: reviewIdSchema,
    categoryId: z.uuid({ error: "Elige una categoría." }),
  }),
  z.strictObject({
    action: z.literal("dismiss"),
    reviewId: reviewIdSchema,
    note: z
      .string()
      .trim()
      .min(1, { error: "Escribe un motivo." })
      .max(REVIEW_DISMISS_NOTE_MAX, { error: "Máximo 200 caracteres." }),
  }),
]);
export type ResolveReviewInput = z.infer<typeof resolveReviewInputSchema>;
export type ResolveReviewResult = { ok: true; message: string } | { ok: false; message: string };

export type ReviewFailureReason =
  | "review_not_found"
  | "candidate_invalid"
  | "candidate_reversed"
  | "account_invalid"
  | "account_archived"
  | "same_account"
  | "currency_changed"
  | "unsupported_currency"
  | "amount_mismatch"
  | "amount_required"
  | "category_invalid"
  | "category_archived"
  | "category_kind_mismatch"
  | "conflict";

export const REVIEW_FAILURE_MESSAGES: Record<ReviewFailureReason, string> = {
  review_not_found: "Esta revisión ya no está pendiente (se resolvió o no existe).",
  candidate_invalid: "Ese movimiento ya no sirve como la otra pata. Recarga la página.",
  candidate_reversed: "Ese movimiento está vinculado como reverso o devolución.",
  account_invalid: "Cuenta inválida.",
  account_archived: "La cuenta está archivada. Restáurala o elige otra.",
  same_account: "La otra pata debe estar en otra cuenta.",
  currency_changed: "La moneda de una cuenta cambió. Recarga la página.",
  unsupported_currency: "La moneda de esta cuenta no admite movimientos nuevos.",
  amount_mismatch: "Con la misma moneda, los dos montos deben ser iguales.",
  amount_required: "Ingresa el monto que llegó a la otra cuenta.",
  category_invalid: "Categoría inválida.",
  category_archived: "La categoría está archivada. Elige otra.",
  category_kind_mismatch: "La categoría no corresponde al tipo del movimiento.",
  conflict: "Los datos cambiaron mientras guardabas. Intenta de nuevo.",
};

/** Traduce el diagnóstico de #112. */
export function fromConversionFailure(r: ConversionFailureReason): ReviewFailureReason {
  switch (r) {
    case "not_found":
    case "not_entry":
    case "same_type":
      return "candidate_invalid";
    case "reversed":
      return "candidate_reversed";
    default:
      return r;
  }
}

/** Espejo del WHERE de `reviewEntrySql`. */
export function diagnoseReviewEntry(
  review: { open: boolean; entryType: EntryType; currency: string } | undefined,
  account: { archived: boolean; currency: string } | undefined,
  category: { kind: EntryType; archived: boolean } | undefined,
): ReviewFailureReason {
  if (!review || !review.open) return "review_not_found";
  if (!account) return "account_invalid";
  if (account.archived) return "account_archived";
  if (account.currency !== review.currency) return "currency_changed";
  if (!category) return "category_invalid";
  if (category.kind !== review.entryType) return "category_kind_mismatch";
  if (category.archived) return "category_archived";
  return "conflict";
}

export type ReviewCandidate = CandidateRef & {
  id: string;
  transferDirection: "in" | "out" | null;
  accountName: string;
  occurredAt: string;
  note: string | null;
  categoryName: string | null;
  convertible: boolean;
};
export type ReviewInboxItem = {
  id: string;
  providerLabel: string;
  accountId: string;
  accountName: string;
  accountArchived: boolean;
  currency: string;
  amountMinor: number;
  occurredAt: string;
  description: string;
  entryType: EntryType;
  direction: "in" | "out";
  reasonCode: string;
  reasonLabel: string;
  reasonText: string;
  firstSeenAt: string;
  duplicateHint: string | null;
  candidates: ReviewCandidate[];
};
