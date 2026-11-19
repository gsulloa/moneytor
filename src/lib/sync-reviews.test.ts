import assert from "node:assert/strict";
import { test } from "node:test";
import type { SyncAction, SyncItem } from "./sync-engine/engine.ts";
import {
  REVIEW_FAILURE_MESSAGES,
  applyAutoResolution,
  autoResolutionsFromPlan,
  diagnoseReviewEntry,
  fromConversionFailure,
  isConvertibleCandidate,
  mergeReview,
  resolveReviewInputSchema,
  reviewDuplicateHint,
  reviewReasonLabel,
  reviewRowsFromPlan,
} from "./sync-reviews.ts";
import type { CandidateRef, ReviewRef, StoredReview } from "./sync-reviews.ts";
import type { ConversionFailureReason } from "./transfer-conversion.ts";

const ACC = "11111111-1111-4111-8111-111111111111";
const ACC2 = "33333333-3333-4333-8333-333333333333";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function item(over: Partial<SyncItem["movement"]> = {}, accountId = ACC, amountMinor = 5000): SyncItem {
  return {
    account: {
      externalRef: "ref",
      accountId,
      accountName: "Cuenta",
      currency: "CLP",
      external: { ref: "ref", name: "Cuenta", kind: "checking", currency: "CLP" },
    },
    movement: {
      externalId: "e1",
      date: "2026-11-10",
      amountMinor: BigInt(amountMinor),
      direction: "out",
      description: "GLOSA",
      status: "posted",
      ...over,
    },
    amountMinor,
  };
}
const review = (
  it: SyncItem,
  code: Extract<SyncAction, { kind: "review" }>["code"] = "counterpart_manual",
  candidateIds: string[] = [],
  reason = "motivo",
): SyncAction => ({ kind: "review", item: it, reason, code, candidateIds });
const plan = (actions: SyncAction[]) => ({ actions });
const existing = {} as never;

test("reviewRowsFromPlan mapea tipo desde la dirección", () => {
  const rows = reviewRowsFromPlan(
    plan([
      review(item({ externalId: "a", direction: "out" })),
      review(item({ externalId: "b", direction: "in" })),
    ]),
  );
  assert.deepEqual(
    rows.map((r) => r.entryType),
    ["expense", "income"],
  );
  assert.equal(rows[0].currency, "CLP");
});

test("reviewRowsFromPlan trunca, filtra candidatos y excluye validación", () => {
  const ids = Array.from({ length: 14 }, (_, i) => U(i + 1));
  const rows = reviewRowsFromPlan(
    plan([
      review(item({ description: "x".repeat(600) }), "link_ambiguous", [...ids, ids[0], "no-uuid"], "y".repeat(700)),
      review(item({ externalId: "i" }), "invalid_amount"),
      review(item({ externalId: "m" }), "missing_id"),
      review(item({ externalId: "o" }), "out_of_range"),
      review(item({ externalId: "s" }, ACC, 0), "counterpart_manual"),
      review(item({ externalId: "" }), "counterpart_manual"),
    ]),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description.length, 500);
  assert.equal(rows[0].reasonText.length, 500);
  assert.deepEqual(rows[0].candidateIds, ids.slice(0, 10));
});

test("reviewRowsFromPlan deduplica claves", () => {
  const rows = reviewRowsFromPlan(
    plan([review(item(), "link_ambiguous"), review(item(), "counterpart_manual")]),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reasonCode, "link_ambiguous");
});

test("autoResolutionsFromPlan", () => {
  const out = item({ externalId: "o" });
  const inn = item({ externalId: "i" }, ACC2);
  const r = autoResolutionsFromPlan(
    plan([
      { kind: "create", item: item({ externalId: "c" }), type: "expense", category: {} as never, note: null, reason: "" },
      { kind: "transfer", out, in: inn, reason: "" },
      { kind: "convert:transfer", item: item({ externalId: "cv" }), existing, reason: "" },
      { kind: "link:existing", item: item({ externalId: "l" }), existing, reason: "" },
      { kind: "link:existing", item: item({ externalId: "ad" }), existing, reason: "", adopted: true },
      { kind: "skip:existing", item: item({ externalId: "s" }), reason: "" },
      { kind: "skip:pending", item: item({ externalId: "p" }), reason: "" },
      review(item({ externalId: "r" })),
    ]),
  );
  assert.deepEqual(r.created, [`${ACC2}|i`, `${ACC}|c`, `${ACC}|cv`, `${ACC}|o`].sort());
  assert.deepEqual(r.linked, [`${ACC}|ad`, `${ACC}|l`, `${ACC}|s`].sort());
});

const incoming = reviewRowsFromPlan(plan([review(item())]))[0];
const T1 = "2026-11-10T10:00:00.000Z";
const T2 = "2026-11-10T21:00:00.000Z";
const T3 = "2026-11-11T09:00:00.000Z";

test("upsert idempotente", () => {
  const r1 = mergeReview(null, incoming, T1);
  const r2 = mergeReview(r1, incoming, T2);
  assert.equal(r2.firstSeenAt, T1);
  assert.equal(r2.lastSeenAt, T2);
  assert.equal(r2.resolution, null);
  assert.deepEqual(mergeReview(r2, incoming, T2), r2);
});

test("descartado se mantiene", () => {
  const r1 = mergeReview(null, incoming, T1);
  const dismissed: StoredReview = { ...r1, resolvedAt: T2, resolution: "dismissed", resolutionNote: "x" };
  const r3 = mergeReview(dismissed, incoming, T3);
  assert.equal(r3.resolution, "dismissed");
  assert.equal(r3.resolvedAt, T2);
  assert.equal(r3.resolutionNote, "x");
  assert.equal(r3.lastSeenAt, T3);
});

test("resuelto en la app y vuelto a review se reabre", () => {
  const r1 = mergeReview(null, incoming, T1);
  for (const resolution of ["created", "converted"] as const) {
    const done: StoredReview = { ...r1, resolvedAt: T2, resolution, resolutionNote: null };
    const re = mergeReview(done, incoming, T3);
    assert.equal(re.resolvedAt, null);
    assert.equal(re.resolution, null);
    assert.equal(re.resolutionNote, null);
  }
});

test("autoresolución y flujo completo", () => {
  const open = mergeReview(null, incoming, T1);
  const done = applyAutoResolution(open, "created", T2);
  assert.equal(done.resolution, "created");
  assert.equal(done.resolvedAt, T2);
  const dismissed: StoredReview = { ...open, resolvedAt: T2, resolution: "dismissed", resolutionNote: "x" };
  assert.deepEqual(applyAutoResolution(dismissed, "linked", T3), dismissed);

  const key = `${incoming.accountId}|${incoming.externalId}`;
  const p2 = plan([{ kind: "create", item: item(), type: "expense", category: {} as never, note: null, reason: "" }]);
  assert.ok(autoResolutionsFromPlan(p2).created.includes(key));
  const p3 = plan([{ kind: "link:existing", item: item(), existing, reason: "" }]);
  assert.ok(autoResolutionsFromPlan(p3).linked.includes(key));
  assert.equal(applyAutoResolution(open, "linked", T2).resolution, "linked");
});

test("isConvertibleCandidate", () => {
  const rv: ReviewRef = { accountId: ACC, currency: "CLP", amountMinor: 5000, entryType: "expense" };
  const c: CandidateRef = { type: "income", reversed: false, accountId: ACC2, currency: "CLP", amountMinor: 5000 };
  assert.equal(isConvertibleCandidate(rv, c), true);
  assert.equal(isConvertibleCandidate(rv, { ...c, type: "expense" }), false);
  assert.equal(isConvertibleCandidate(rv, { ...c, accountId: ACC }), false);
  assert.equal(isConvertibleCandidate(rv, { ...c, reversed: true }), false);
  assert.equal(isConvertibleCandidate(rv, { ...c, type: "transfer" }), false);
  assert.equal(isConvertibleCandidate(rv, { ...c, amountMinor: 4000 }), false);
  assert.equal(isConvertibleCandidate(rv, { ...c, currency: "USD", amountMinor: 4000 }), true);
});

test("resolveReviewInputSchema", () => {
  const reviewId = U(1);
  const ok = (v: unknown) => resolveReviewInputSchema.safeParse(v).success;
  assert.ok(ok({ action: "transfer_candidate", reviewId, candidateId: U(2) }));
  assert.ok(ok({ action: "transfer_account", reviewId, accountId: U(3) }));
  assert.ok(ok({ action: "transfer_account", reviewId, accountId: U(3), amount: "50" }));
  assert.ok(ok({ action: "entry", reviewId, categoryId: U(4) }));
  assert.ok(ok({ action: "dismiss", reviewId, note: "No corresponde" }));
  assert.ok(!ok({ action: "entry", reviewId: "x", categoryId: U(4) }));
  assert.ok(!ok({ action: "entry", reviewId, categoryId: U(4), extra: 1 }));
  assert.ok(!ok({ action: "link", reviewId }));
  assert.ok(!ok({ action: "dismiss", reviewId, note: "   " }));
  assert.ok(!ok({ action: "dismiss", reviewId, note: "x".repeat(201) }));
  assert.ok(ok({ action: "dismiss", reviewId, note: "x".repeat(200) }));
});

test("fromConversionFailure", () => {
  const expected: Record<ConversionFailureReason, string> = {
    not_found: "candidate_invalid",
    not_entry: "candidate_invalid",
    same_type: "candidate_invalid",
    reversed: "candidate_reversed",
    same_account: "same_account",
    account_invalid: "account_invalid",
    account_archived: "account_archived",
    currency_changed: "currency_changed",
    amount_mismatch: "amount_mismatch",
    conflict: "conflict",
  };
  for (const [k, v] of Object.entries(expected)) {
    const got = fromConversionFailure(k as ConversionFailureReason);
    assert.equal(got, v);
    assert.ok(got in REVIEW_FAILURE_MESSAGES);
  }
});

test("diagnoseReviewEntry", () => {
  const rv = { open: true, entryType: "expense" as const, currency: "CLP" };
  const account = { archived: false, currency: "CLP" };
  const category = { kind: "expense" as const, archived: false };
  assert.equal(diagnoseReviewEntry(undefined, account, category), "review_not_found");
  assert.equal(diagnoseReviewEntry({ ...rv, open: false }, account, category), "review_not_found");
  assert.equal(diagnoseReviewEntry(rv, undefined, category), "account_invalid");
  assert.equal(diagnoseReviewEntry(rv, { ...account, archived: true }, category), "account_archived");
  assert.equal(diagnoseReviewEntry(rv, { ...account, currency: "USD" }, category), "currency_changed");
  assert.equal(diagnoseReviewEntry(rv, account, undefined), "category_invalid");
  assert.equal(diagnoseReviewEntry(rv, account, { ...category, kind: "income" }), "category_kind_mismatch");
  assert.equal(diagnoseReviewEntry(rv, account, { ...category, archived: true }), "category_archived");
  assert.equal(diagnoseReviewEntry(rv, account, category), "conflict");
});

test("reviewDuplicateHint y etiquetas", () => {
  for (const c of ["link_ambiguous", "link_contested", "adopt_ambiguous", "adopt_contested"]) {
    assert.notEqual(reviewDuplicateHint(c), null);
  }
  assert.equal(reviewDuplicateHint("counterpart_manual"), null);
  assert.equal(reviewReasonLabel("counterpart_manual"), "Otra pata manual o de archivo");
  assert.equal(reviewReasonLabel("zzz"), "Por revisar");
});
