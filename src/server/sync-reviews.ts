import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { accounts, categories, syncReviews } from "../db/schema";
import { isCurrencyCode, type CurrencyCode } from "../lib/money";
import { UNCATEGORIZED_CATEGORY_NAME } from "../lib/sync-engine/categorize";
import {
  REVIEW_PAGE_SIZE,
  diagnoseReviewEntry,
  fromConversionFailure,
  isConvertibleCandidate,
  reviewDuplicateHint,
  reviewReasonLabel,
  type ReviewCandidate,
  type ReviewFailureReason,
  type ReviewInboxItem,
} from "../lib/sync-reviews";
import { sourceLabel } from "../lib/transaction-source";
import type {
  AccountOption,
  CategoryOption,
  EntryType,
  TransactionCursor,
  TransferInput,
} from "../lib/transactions";
import { rowsOf } from "./bank-imports";
import { activeCategoriesQuery } from "./categories";
import { UNIQUE_VIOLATION, pgErrorCode } from "./pg-errors";
import { convertCreateSql, diagnoseConversion } from "./transfer-conversions";
import { diagnoseTransfer } from "./transfers";

/*
 * #115: bandeja «Por revisar». Cada resolución es UNA sentencia SQL (neon-http no tiene transacciones
 * interactivas) que escribe y marca la revisión; si el guard no calza no se escribe nada. Monto, fecha,
 * cuenta del banco y glosa salen de la fila de `sync_reviews`, nunca del cliente. Ver docs/architecture.md.
 */

export function openReviewsCountQuery(userId: string) {
  return getDb()
    .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
    .from(syncReviews)
    .where(and(eq(syncReviews.userId, userId), isNull(syncReviews.resolvedAt)));
}

export function activeAccountOptionsQuery(userId: string) {
  return getDb()
    .select({ id: accounts.id, name: accounts.name, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), isNull(accounts.archivedAt)))
    .orderBy(asc(sql`lower(${accounts.name})`));
}

/** Página de la bandeja (con candidatos agregados en SQL), `limit REVIEW_PAGE_SIZE + 1`. */
export function reviewInboxSql(userId: string, cursor: TransactionCursor | null): SQL {
  const cursorFilter = cursor
    ? sql`and (r.occurred_at, r.id) < (${cursor.occurredAt}::date, ${cursor.id}::uuid)`
    : sql``;
  return sql`
    select r.id::text as id, r.provider, r.account_id::text as account_id, a.name as account_name,
           (a.archived_at is not null) as account_archived, r.currency::text as currency,
           r.amount_minor::text as amount_minor, r.occurred_at::text as occurred_at, r.description,
           r.entry_type, r.direction, r.reason_code, r.reason_text, r.first_seen_at::text as first_seen_at,
           coalesce((
             select json_agg(json_build_object(
               'id', t.id, 'type', t.type, 'transferDirection', t.transfer_direction,
               'accountId', t.account_id, 'accountName', ca.name, 'currency', ca.currency,
               'amountMinor', t.amount_minor::text, 'occurredAt', t.occurred_at::text, 'note', t.note,
               'categoryName', cat.name, 'reversed', t.reversal_group_id is not null)
               order by t.occurred_at, t.id)
             from jsonb_array_elements_text(r.candidate_ids) as cid(id)
             join transactions t on t.id = cid.id::uuid and t.user_id = ${userId}::uuid
             join accounts ca on ca.id = t.account_id and ca.user_id = ${userId}::uuid
             left join categories cat on cat.id = t.category_id and cat.user_id = ${userId}::uuid
           ), '[]'::json) as candidates
    from sync_reviews r
    join accounts a on a.id = r.account_id and a.user_id = ${userId}::uuid
    where r.user_id = ${userId}::uuid and r.resolved_at is null
      ${cursorFilter}
    order by r.occurred_at desc, r.id desc
    limit ${REVIEW_PAGE_SIZE + 1}::int`;
}

export type ReviewInboxData = {
  items: ReviewInboxItem[];
  nextCursor: TransactionCursor | null;
  total: number;
  accounts: AccountOption[];
  categories: CategoryOption[];
};

type RawCandidate = {
  id: string;
  type: "income" | "expense" | "transfer";
  transferDirection: "in" | "out" | null;
  accountId: string;
  accountName: string;
  currency: string;
  amountMinor: string;
  occurredAt: string;
  note: string | null;
  categoryName: string | null;
  reversed: boolean;
};

function parseCandidates(raw: unknown): RawCandidate[] {
  if (Array.isArray(raw)) return raw as RawCandidate[];
  if (typeof raw === "string") {
    try {
      const v: unknown = JSON.parse(raw);
      return Array.isArray(v) ? (v as RawCandidate[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Una petición HTTP (db.batch): página, cuentas activas, categorías activas y conteo. */
export async function getReviewInboxData(
  userId: string,
  cursor: TransactionCursor | null,
): Promise<ReviewInboxData> {
  const db = getDb();
  const [pageRes, accountRows, categoryRows, countRows] = await db.batch([
    db.execute(reviewInboxSql(userId, cursor)),
    activeAccountOptionsQuery(userId),
    activeCategoriesQuery(userId),
    openReviewsCountQuery(userId),
  ]);
  const rows = rowsOf(pageRes);
  const hasMore = rows.length > REVIEW_PAGE_SIZE;
  const page = rows.slice(0, REVIEW_PAGE_SIZE);
  const items: ReviewInboxItem[] = page.map((r) => {
    const entryType = String(r.entry_type) as EntryType;
    const accountId = String(r.account_id);
    const currency = String(r.currency);
    const amountMinor = Number(r.amount_minor);
    const code = String(r.reason_code);
    const candidates: ReviewCandidate[] = parseCandidates(r.candidates).map((c) => {
      const base = {
        type: c.type,
        reversed: c.reversed === true,
        accountId: String(c.accountId),
        currency: String(c.currency),
        amountMinor: Number(c.amountMinor),
      };
      return {
        ...base,
        id: String(c.id),
        transferDirection: c.transferDirection ?? null,
        accountName: String(c.accountName),
        occurredAt: String(c.occurredAt),
        note: c.note ?? null,
        categoryName: c.categoryName ?? null,
        convertible: isConvertibleCandidate({ accountId, currency, amountMinor, entryType }, base),
      };
    });
    const provider = String(r.provider);
    return {
      id: String(r.id),
      providerLabel: sourceLabel(`bank-sync:${provider}`) ?? provider,
      accountId,
      accountName: String(r.account_name),
      accountArchived: r.account_archived === true,
      currency,
      amountMinor,
      occurredAt: String(r.occurred_at),
      description: String(r.description ?? ""),
      entryType,
      direction: String(r.direction) === "in" ? "in" : "out",
      reasonCode: code,
      reasonLabel: reviewReasonLabel(code),
      reasonText: String(r.reason_text ?? ""),
      firstSeenAt: String(r.first_seen_at),
      duplicateHint: reviewDuplicateHint(code),
      candidates,
    };
  });
  const last = page[page.length - 1];
  const fallback = UNCATEGORIZED_CATEGORY_NAME.toLowerCase();
  return {
    items,
    nextCursor:
      hasMore && last ? { occurredAt: String(last.occurred_at), id: String(last.id) } : null,
    total: countRows[0]?.count ?? 0,
    accounts: accountRows.map((a) => ({ id: a.id, name: a.name, currency: a.currency, archived: false })),
    categories: categoryRows
      .filter((c) => c.name.toLowerCase() !== fallback)
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        color: c.color,
        icon: c.icon,
        archived: false,
      })),
  };
}

export type OpenReview = {
  id: string;
  accountId: string;
  accountCurrency: string;
  accountArchived: boolean;
  currency: string;
  amountMinor: number;
  occurredAt: string;
  description: string;
  entryType: EntryType;
  direction: "in" | "out";
  candidateIds: string[];
};

/** Revisión abierta del usuario (con su cuenta), o null. */
export async function getOpenReview(userId: string, reviewId: string): Promise<OpenReview | null> {
  const [r] = await getDb()
    .select({
      id: syncReviews.id,
      accountId: syncReviews.accountId,
      accountCurrency: accounts.currency,
      archivedAt: accounts.archivedAt,
      currency: syncReviews.currency,
      amountMinor: syncReviews.amountMinor,
      occurredAt: syncReviews.occurredAt,
      description: syncReviews.description,
      entryType: syncReviews.entryType,
      direction: syncReviews.direction,
      candidateIds: syncReviews.candidateIds,
    })
    .from(syncReviews)
    .innerJoin(accounts, and(eq(accounts.id, syncReviews.accountId), eq(accounts.userId, userId)))
    .where(
      and(
        eq(syncReviews.id, reviewId),
        eq(syncReviews.userId, userId),
        isNull(syncReviews.resolvedAt),
      ),
    )
    .limit(1);
  if (!r) return null;
  return {
    id: r.id,
    accountId: r.accountId,
    accountCurrency: r.accountCurrency,
    accountArchived: r.archivedAt !== null,
    currency: r.currency,
    amountMinor: r.amountMinor,
    occurredAt: r.occurredAt,
    description: r.description,
    entryType: r.entryType === "income" ? "income" : "expense",
    direction: r.direction === "in" ? "in" : "out",
    candidateIds: Array.isArray(r.candidateIds) ? r.candidateIds : [],
  };
}

export type ReviewMutationResult = { ok: true } | { ok: false; reason: ReviewFailureReason };

/** Convierte el candidato en transferencia y crea la pata del banco (sin external_id); marca `converted`. */
export async function resolveReviewWithCandidate(
  userId: string,
  reviewId: string,
  candidateId: string,
): Promise<ReviewMutationResult> {
  const review = await getOpenReview(userId, reviewId);
  if (!review) return { ok: false, reason: "review_not_found" };
  if (!review.candidateIds.includes(candidateId)) return { ok: false, reason: "candidate_invalid" };
  const input = {
    sourceId: candidateId,
    accountId: review.accountId,
    currency: review.currency,
    amountMinor: review.amountMinor,
    occurredAt: review.occurredAt,
  };
  try {
    const res = await getDb().execute(convertCreateSql(userId, randomUUID(), input, { reviewId }));
    const row = rowsOf(res)[0];
    if (row && Number(row.updated) === 1 && Number(row.inserted) === 1 && Number(row.resolved) === 1) {
      return { ok: true };
    }
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  if (!(await getOpenReview(userId, reviewId))) return { ok: false, reason: "review_not_found" };
  return {
    ok: false,
    reason: fromConversionFailure(await diagnoseConversion(userId, { mode: "create", ...input })),
  };
}

/** Crea las dos patas (la del banco sin external_id) y marca `created`. Guard del review incluido. */
export function reviewTransferSql(
  userId: string,
  groupId: string,
  reviewId: string,
  input: TransferInput,
): SQL {
  return sql`
    with refs as (
      select src.id as src_id, dst.id as dst_id, rv.id as rv_id
      from accounts src, accounts dst, sync_reviews rv
      where src.id = ${input.fromAccountId}::uuid and src.user_id = ${userId}::uuid
        and src.archived_at is null and src.currency = ${input.fromCurrency}
        and dst.id = ${input.toAccountId}::uuid and dst.user_id = ${userId}::uuid
        and dst.archived_at is null and dst.currency = ${input.toCurrency}
        and src.id <> dst.id
        and (src.currency <> dst.currency or ${input.amountOutMinor}::bigint = ${input.amountInMinor}::bigint)
        and rv.id = ${reviewId}::uuid and rv.user_id = ${userId}::uuid and rv.resolved_at is null
        and rv.occurred_at = ${input.occurredAt}::date
        and ((rv.direction = 'out' and rv.account_id = src.id and rv.amount_minor = ${input.amountOutMinor}::bigint)
          or (rv.direction = 'in' and rv.account_id = dst.id and rv.amount_minor = ${input.amountInMinor}::bigint))
      for share of src, dst
      for update of rv
    ),
    ins as (
      insert into transactions (user_id, account_id, type, amount_minor, occurred_at, note, transfer_group_id, transfer_direction)
      select ${userId}::uuid,
             case when legs.dir = 'out' then refs.src_id else refs.dst_id end,
             'transfer'::transaction_type,
             case when legs.dir = 'out' then ${input.amountOutMinor}::bigint else ${input.amountInMinor}::bigint end,
             ${input.occurredAt}::date, ${input.note}, ${groupId}::uuid, legs.dir
      from refs cross join (values ('out'::transfer_direction), ('in'::transfer_direction)) as legs(dir)
      returning id
    ),
    rsv as (
      update sync_reviews r set resolved_at = now(), resolution = 'created', updated_at = now()
      from refs where r.id = refs.rv_id and r.user_id = ${userId}::uuid and exists (select 1 from ins)
      returning r.id
    )
    select (select count(*) from ins)::int as inserted, (select count(*) from rsv)::int as resolved`;
}

function mapTransferFailure(reason: string): ReviewFailureReason {
  switch (reason) {
    case "same_account":
      return "same_account";
    case "from_invalid":
    case "to_invalid":
      return "account_invalid";
    case "from_archived":
    case "to_archived":
      return "account_archived";
    case "currency_changed":
      return "currency_changed";
    case "amount_mismatch":
      return "amount_mismatch";
    default:
      return "conflict";
  }
}

export async function resolveReviewAsTransfer(
  userId: string,
  review: OpenReview,
  other: { accountId: string; currency: CurrencyCode; amountMinor: number },
): Promise<ReviewMutationResult> {
  if (!isCurrencyCode(review.currency)) return { ok: false, reason: "unsupported_currency" };
  const input: TransferInput =
    review.direction === "out"
      ? {
          fromAccountId: review.accountId,
          toAccountId: other.accountId,
          fromCurrency: review.currency,
          toCurrency: other.currency,
          amountOutMinor: review.amountMinor,
          amountInMinor: other.amountMinor,
          occurredAt: review.occurredAt,
          note: review.description || null,
        }
      : {
          fromAccountId: other.accountId,
          toAccountId: review.accountId,
          fromCurrency: other.currency,
          toCurrency: review.currency,
          amountOutMinor: other.amountMinor,
          amountInMinor: review.amountMinor,
          occurredAt: review.occurredAt,
          note: review.description || null,
        };
  try {
    const res = await getDb().execute(reviewTransferSql(userId, randomUUID(), review.id, input));
    const row = rowsOf(res)[0];
    if (row && Number(row.inserted) === 2 && Number(row.resolved) === 1) return { ok: true };
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  if (!(await getOpenReview(userId, review.id))) return { ok: false, reason: "review_not_found" };
  return { ok: false, reason: mapTransferFailure(await diagnoseTransfer(userId, input)) };
}

/** Crea el ingreso/gasto del banco (sin external_id) con la categoría elegida y marca `created`. */
export function reviewEntrySql(userId: string, reviewId: string, categoryId: string): SQL {
  return sql`
    with refs as (
      select rv.id as rv_id, rv.account_id, rv.entry_type, rv.amount_minor, rv.occurred_at, rv.description, c.id as cat_id
      from sync_reviews rv, accounts a, categories c
      where rv.id = ${reviewId}::uuid and rv.user_id = ${userId}::uuid and rv.resolved_at is null
        and a.id = rv.account_id and a.user_id = ${userId}::uuid and a.archived_at is null and a.currency = rv.currency
        and c.id = ${categoryId}::uuid and c.user_id = ${userId}::uuid and c.archived_at is null
        and c.kind::text = rv.entry_type
      for update of rv
      for share of a, c
    ),
    ins as (
      insert into transactions (user_id, account_id, category_id, type, amount_minor, occurred_at, note)
      select ${userId}::uuid, refs.account_id, refs.cat_id, refs.entry_type::transaction_type, refs.amount_minor,
             refs.occurred_at, nullif(refs.description, '')
      from refs
      returning id
    ),
    rsv as (
      update sync_reviews r set resolved_at = now(), resolution = 'created', updated_at = now()
      from refs where r.id = refs.rv_id and r.user_id = ${userId}::uuid and exists (select 1 from ins)
      returning r.id
    )
    select (select count(*) from ins)::int as inserted, (select count(*) from rsv)::int as resolved`;
}

export async function resolveReviewAsEntry(
  userId: string,
  reviewId: string,
  categoryId: string,
): Promise<ReviewMutationResult> {
  const review = await getOpenReview(userId, reviewId);
  if (!review) return { ok: false, reason: "review_not_found" };
  if (!isCurrencyCode(review.currency)) return { ok: false, reason: "unsupported_currency" };
  try {
    const res = await getDb().execute(reviewEntrySql(userId, reviewId, categoryId));
    const row = rowsOf(res)[0];
    if (row && Number(row.inserted) === 1 && Number(row.resolved) === 1) return { ok: true };
  } catch (e) {
    if (pgErrorCode(e) === UNIQUE_VIOLATION) return { ok: false, reason: "conflict" };
    throw e;
  }
  const [current, catRows] = await Promise.all([
    getOpenReview(userId, reviewId),
    getDb()
      .select({ kind: categories.kind, archivedAt: categories.archivedAt })
      .from(categories)
      .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
      .limit(1),
  ]);
  const cat = catRows[0];
  return {
    ok: false,
    reason: diagnoseReviewEntry(
      current
        ? { open: true, entryType: current.entryType, currency: current.currency }
        : undefined,
      current
        ? { archived: current.accountArchived, currency: current.accountCurrency }
        : undefined,
      cat ? { kind: cat.kind, archived: cat.archivedAt !== null } : undefined,
    ),
  };
}

export async function dismissReview(
  userId: string,
  reviewId: string,
  note: string,
): Promise<ReviewMutationResult> {
  const rows = await getDb()
    .update(syncReviews)
    .set({ resolvedAt: sql`now()`, resolution: "dismissed", resolutionNote: note })
    .where(
      and(
        eq(syncReviews.id, reviewId),
        eq(syncReviews.userId, userId),
        isNull(syncReviews.resolvedAt),
      ),
    )
    .returning({ id: syncReviews.id });
  return rows.length === 1 ? { ok: true } : { ok: false, reason: "review_not_found" };
}
