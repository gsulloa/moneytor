// #118: posibles duplicados. Lógica pura (node --test); imports relativos con .ts.
import { z } from "zod";
import { normalizeDescription } from "./sync-engine/text.ts";
import { UNCATEGORIZED_CATEGORY_NAME } from "./sync-engine/categorize.ts";
import { sha1Hex } from "./sha1.ts";
import { daysAfter } from "./reversals.ts";

export const DUPLICATES_PATH = "/movimientos/duplicados";
export const DUPLICATE_WINDOW_MONTHS = 13;
export const DUPLICATE_MAX_DAYS = 1;
export const DUPLICATE_CANDIDATES_LIMIT = 1000;
export const DUPLICATE_GROUPS_SHOWN = 50;
export const DUPLICATE_GROUP_MAX_IDS = 20;

export type DuplicateEntryType = "income" | "expense";
/** Fila candidata que devuelve el servidor (nunca viaja external_id al cliente). */
export type DuplicateCandidateRow = {
  id: string;
  accountId: string;
  accountName: string;
  currency: string;
  type: DuplicateEntryType;
  amountMinor: number;
  occurredAt: string;
  note: string | null;
  source: string | null;
  hasExternalId: boolean;
  categoryId: string | null;
  categoryName: string | null;
  hasReceipt: boolean;
  createdRank: number;
};
export type DuplicateRowAction = "keep" | "delete" | "mark";
export type DuplicateOrigin = "bank" | "import" | "manual";
export type DuplicateGroupRow = {
  id: string;
  occurredAt: string;
  note: string | null;
  categoryName: string | null;
  origin: DuplicateOrigin;
  action: DuplicateRowAction;
};
export type DuplicateGroup = {
  key: string;
  accountName: string;
  currency: string;
  type: DuplicateEntryType;
  amountMinor: number;
  ids: string[];
  rows: DuplicateGroupRow[];
};
export type DuplicateGroupsResult = { groups: DuplicateGroup[]; total: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Glosa normalizada: sin acentos, mayúsculas, sin sufijos finales "(2)". null ≡ "". */
export function normalizeDuplicateNote(note: string | null): string {
  return normalizeDescription(note ?? "")
    .replace(/(\s*\(\d+\))+$/, "")
    .trim();
}

export function duplicateGroupKey(ids: readonly string[]): string {
  return sha1Hex([...ids].sort().join(","));
}

export function duplicateOrigin(source: string | null): DuplicateOrigin {
  if (source?.startsWith("bank-sync:")) return "bank";
  if (source?.startsWith("import:")) return "import";
  return "manual";
}

function isCategorized(r: DuplicateCandidateRow): boolean {
  return (
    r.categoryId !== null &&
    r.categoryName?.toLowerCase() !== UNCATEGORIZED_CATEGORY_NAME.toLowerCase()
  );
}

/** Fila que se conserva: ticket, categorizada, creada primero, menor id. */
export function pickKeeper(rows: readonly DuplicateCandidateRow[]): string {
  const sorted = [...rows].sort((a, b) => {
    if (a.hasReceipt !== b.hasReceipt) return a.hasReceipt ? -1 : 1;
    const ca = isCategorized(a);
    const cb = isCategorized(b);
    if (ca !== cb) return ca ? -1 : 1;
    if (a.createdRank !== b.createdRank) return a.createdRank - b.createdRank;
    return cmp(a.id, b.id);
  });
  return sorted[0].id;
}

export function rowAction(
  row: Pick<DuplicateCandidateRow, "id" | "hasExternalId">,
  keeperId: string,
): DuplicateRowAction {
  if (row.id === keeperId) return "keep";
  return row.hasExternalId ? "mark" : "delete";
}

export function buildDuplicateGroups(
  rows: readonly DuplicateCandidateRow[],
  dismissed: ReadonlySet<string>,
  shown = DUPLICATE_GROUPS_SHOWN,
): DuplicateGroupsResult {
  const buckets = new Map<string, DuplicateCandidateRow[]>();
  for (const r of rows) {
    const k = `${r.accountId}|${r.type}|${r.amountMinor}|${normalizeDuplicateNote(r.note)}`;
    const list = buckets.get(k);
    if (list) list.push(r);
    else buckets.set(k, [r]);
  }

  const built: { group: DuplicateGroup; maxDate: string }[] = [];
  for (const bucket of buckets.values()) {
    bucket.sort(
      (a, b) => cmp(a.occurredAt, b.occurredAt) || a.createdRank - b.createdRank || cmp(a.id, b.id),
    );
    let i = 0;
    while (i < bucket.length) {
      const anchor = bucket[i];
      const members = [anchor];
      let j = i + 1;
      while (
        j < bucket.length &&
        daysAfter(anchor.occurredAt, bucket[j].occurredAt) <= DUPLICATE_MAX_DAYS
      ) {
        members.push(bucket[j]);
        j++;
      }
      i = j;
      if (members.length < 2 || members.length > DUPLICATE_GROUP_MAX_IDS) continue;
      const ids = members.map((m) => m.id);
      const key = duplicateGroupKey(ids);
      if (dismissed.has(key)) continue;
      const keeperId = pickKeeper(members);
      const ordered = [...members].sort(
        (a, b) => cmp(a.occurredAt, b.occurredAt) || cmp(a.id, b.id),
      );
      built.push({
        maxDate: ordered[ordered.length - 1].occurredAt,
        group: {
          key,
          accountName: anchor.accountName,
          currency: anchor.currency,
          type: anchor.type,
          amountMinor: anchor.amountMinor,
          ids: ordered.map((m) => m.id),
          rows: ordered.map((m) => ({
            id: m.id,
            occurredAt: m.occurredAt,
            note: m.note,
            categoryName: m.categoryName,
            origin: duplicateOrigin(m.source),
            action: rowAction(m, keeperId),
          })),
        },
      });
    }
  }
  built.sort((a, b) => cmp(b.maxDate, a.maxDate) || cmp(a.group.key, b.group.key));
  return { groups: built.slice(0, shown).map((b) => b.group), total: built.length };
}

export type DuplicateGroupRowFull = DuplicateCandidateRow & {
  transferGroupId: string | null;
  reversalGroupId: string | null;
  duplicateOf: string | null;
};

export type DuplicateResolutionPlan =
  | {
      ok: true;
      keeperId: string;
      accountId: string;
      type: DuplicateEntryType;
      amountMinor: number;
      items: { id: string; role: DuplicateRowAction; occurredAt: string; note: string | null }[];
    }
  | { ok: false };

export function planDuplicateResolution(
  rows: readonly DuplicateGroupRowFull[],
): DuplicateResolutionPlan {
  if (rows.length < 2 || rows.length > DUPLICATE_GROUP_MAX_IDS) return { ok: false };
  const first = rows[0];
  const norm = normalizeDuplicateNote(first.note);
  for (const r of rows) {
    if (
      (r.type as string) === "transfer" ||
      r.transferGroupId !== null ||
      r.reversalGroupId !== null ||
      r.duplicateOf !== null ||
      r.accountId !== first.accountId ||
      r.type !== first.type ||
      r.amountMinor !== first.amountMinor ||
      normalizeDuplicateNote(r.note) !== norm
    ) {
      return { ok: false };
    }
  }
  const dates = rows.map((r) => r.occurredAt).sort(cmp);
  if (daysAfter(dates[0], dates[dates.length - 1]) > DUPLICATE_MAX_DAYS) return { ok: false };
  const keeperId = pickKeeper(rows);
  return {
    ok: true,
    keeperId,
    accountId: first.accountId,
    type: first.type,
    amountMinor: first.amountMinor,
    items: rows.map((r) => ({
      id: r.id,
      role: rowAction(r, keeperId),
      occurredAt: r.occurredAt,
      note: r.note,
    })),
  };
}

export const duplicateGroupInputSchema = z.strictObject({
  ids: z
    .array(z.uuid())
    .min(2)
    .max(DUPLICATE_GROUP_MAX_IDS)
    .refine((ids) => new Set(ids).size === ids.length, { error: "Selección repetida." }),
});

export type DuplicateFailureReason = "not_found" | "stale";
export const DUPLICATE_FAILURE_MESSAGES: Record<DuplicateFailureReason, string> = {
  not_found: "No encontramos esos movimientos.",
  stale: "El grupo cambió (se editó o ya se resolvió). Recarga la página.",
};
export type DuplicateActionResult = { ok: true; message: string } | { ok: false; message: string };
