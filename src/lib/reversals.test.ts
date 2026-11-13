import { test } from "node:test";
import assert from "node:assert/strict";
import {
  balanceDelta,
  buildReversalInfo,
  countedMinor,
  matchReversalPairs,
  refundedByGroup,
  reversalBadge,
  validateRefundLink,
  type LedgerRow,
  type ReversalEdge,
  type ReversalRow,
} from "./reversals.ts";
import { periodFor } from "./periods.ts";
import { summarizeBudgetSpend, type BudgetSpendGroup } from "./budget-fx.ts";

let seq = 0;
const row = (over: Partial<LedgerRow>): LedgerRow => ({
  id: `r${++seq}`,
  type: "expense",
  transferDirection: null,
  amountMinor: 0,
  occurredAt: "2026-10-28",
  categoryId: "cat-viajes",
  reversalGroupId: null,
  ...over,
});

function totals(rows: LedgerRow[], range: { start: string; end: string }) {
  const refunded = refundedByGroup(rows);
  let expense = BigInt(0);
  let income = BigInt(0);
  for (const r of rows) {
    if (r.occurredAt < range.start || r.occurredAt > range.end) continue;
    const c = countedMinor(r, refunded);
    if (c <= BigInt(0)) continue;
    if (r.type === "expense") expense += c;
    if (r.type === "income") income += c;
  }
  return { expense, income };
}

const info = (r: LedgerRow, refundedMinor: number, rx?: LedgerRow) =>
  buildReversalInfo({
    id: r.id,
    type: r.type,
    amountMinor: r.amountMinor,
    occurredAt: r.occurredAt,
    reversalGroupId: r.reversalGroupId,
    refundedMinor,
    rxId: rx?.id ?? null,
    rxAmountMinor: rx?.amountMinor ?? null,
    rxOccurredAt: rx?.occurredAt ?? null,
  });

test("reverso total: no cuenta ni como gasto ni como ingreso", () => {
  const g = "g1";
  const e = row({ amountMinor: 960000, occurredAt: "2026-10-20", reversalGroupId: g });
  const i = row({ type: "income", amountMinor: 960000, occurredAt: "2026-10-22", reversalGroupId: g });
  const t = totals([e, i], periodFor("2026-10-15", "monthly"));
  assert.equal(t.expense, BigInt(0));
  assert.equal(t.income, BigInt(0));
  const inf = info(e, 960000);
  assert.equal(inf?.full, true);
  assert.equal(reversalBadge(inf), "Reverso");
});

test("devolución parcial: el gasto cuenta el neto y el ingreso 0", () => {
  const g = "g1";
  const e = row({ amountMinor: 300000, reversalGroupId: g });
  const i = row({ type: "income", amountMinor: 250000, reversalGroupId: g });
  const refunded = refundedByGroup([e, i]);
  assert.equal(countedMinor(e, refunded), BigInt(50000));
  assert.equal(countedMinor(i, refunded), BigInt(0));
});

test("varias devoluciones", () => {
  const g = "g1";
  const e = row({ amountMinor: 100000, reversalGroupId: g });
  const i1 = row({ type: "income", amountMinor: 30000, reversalGroupId: g });
  const i2 = row({ type: "income", amountMinor: 20000, reversalGroupId: g });
  const refunded = refundedByGroup([e, i1, i2]);
  assert.equal(refunded.get(g), BigInt(50000));
  assert.equal(countedMinor(e, refunded), BigInt(50000));
  assert.equal(countedMinor(i1, refunded) + countedMinor(i2, refunded), BigInt(0));
});

const rr = (over: Partial<ReversalRow>): ReversalRow => ({
  id: `v${++seq}`,
  type: "income",
  accountId: "A",
  amountMinor: 50000,
  occurredAt: "2026-10-30",
  transferGroupId: null,
  reversalGroupId: null,
  ...over,
});
const exp = (over: Partial<ReversalRow> = {}) =>
  rr({ id: "exp", type: "expense", amountMinor: 100000, occurredAt: "2026-10-28", ...over });

test("validateRefundLink", () => {
  const ok = validateRefundLink(exp(), [rr({ amountMinor: 40000 })], 0);
  assert.deepEqual(ok, { ok: true, refundedMinor: 40000, netMinor: 60000 });
  assert.deepEqual(validateRefundLink(exp(), [rr({ amountMinor: 50000 }), rr({ amountMinor: 60000 })], 0), {
    ok: false,
    reason: "exceeds_expense",
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ amountMinor: 50000 })], 60000), {
    ok: false,
    reason: "exceeds_expense",
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ amountMinor: 100000 })], 0), {
    ok: true,
    refundedMinor: 100000,
    netMinor: 0,
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ occurredAt: "2026-10-27" })], 0), {
    ok: false,
    reason: "before_expense",
  });
  assert.equal(validateRefundLink(exp(), [rr({ occurredAt: "2026-12-27" })], 0).ok, true); // +60
  assert.deepEqual(validateRefundLink(exp(), [rr({ occurredAt: "2026-12-28" })], 0), {
    ok: false,
    reason: "too_late",
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ accountId: "B" })], 0), {
    ok: false,
    reason: "different_account",
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ reversalGroupId: "x" })], 0), {
    ok: false,
    reason: "already_linked",
  });
  assert.deepEqual(validateRefundLink(exp(), [rr({ type: "transfer", transferGroupId: "t" })], 0), {
    ok: false,
    reason: "not_income",
  });
  assert.deepEqual(validateRefundLink(undefined, [rr({})], 0), { ok: false, reason: "not_found" });
});

test("neto en el periodo del gasto", () => {
  const g = "g1";
  const e = row({ amountMinor: 300000, occurredAt: "2026-10-28", reversalGroupId: g });
  const i = row({ type: "income", amountMinor: 250000, occurredAt: "2026-11-03", reversalGroupId: g });
  const oct = totals([e, i], periodFor("2026-10-28", "monthly"));
  assert.equal(oct.expense, BigInt(50000));
  const nov = totals([e, i], periodFor("2026-11-15", "monthly"));
  assert.equal(nov.expense, BigInt(0));
  assert.equal(nov.income, BigInt(0));
});

test("presupuesto con el neto", () => {
  const g = "g1";
  const rows = [
    row({ amountMinor: 300000, occurredAt: "2026-10-28", reversalGroupId: g }),
    row({ type: "income", amountMinor: 250000, occurredAt: "2026-11-03", reversalGroupId: g }),
    row({ amountMinor: 20000, occurredAt: "2026-10-10" }),
  ];
  const refunded = refundedByGroup(rows);
  let minor = BigInt(0);
  let count = 0;
  for (const r of rows) {
    if (r.type !== "expense" || !r.occurredAt.startsWith("2026-10")) continue;
    const c = countedMinor(r, refunded);
    if (c > BigInt(0)) {
      minor += c;
      count += 1;
    }
  }
  const groups: BudgetSpendGroup[] = [{ currency: "CLP", month: "2026-10", minor, count }];
  assert.equal(summarizeBudgetSpend("CLP", groups, new Map()).spentMinor, 70000);
});

const edge = (e: string, i: string, ed: string, id: string): ReversalEdge => ({
  expenseId: e,
  incomeId: i,
  accountId: "A",
  accountName: "Banco",
  currency: "CLP",
  amountMinor: 1000,
  expenseDate: ed,
  incomeDate: id,
  expenseNote: null,
  incomeNote: null,
});

test("matchReversalPairs", () => {
  assert.deepEqual(matchReversalPairs([]), []);
  const one = matchReversalPairs([
    edge("e1", "i1", "2026-10-01", "2026-10-03"),
    edge("e1", "i2", "2026-10-01", "2026-10-06"),
  ]);
  assert.deepEqual(one.map((p) => p.incomeId), ["i1"]);
  const two = matchReversalPairs([
    edge("e1", "i1", "2026-10-01", "2026-10-03"),
    edge("e2", "i1", "2026-10-01", "2026-10-03"),
  ]);
  assert.equal(two.length, 1);
  const crossed = [
    edge("e1", "i1", "2026-10-01", "2026-10-02"),
    edge("e1", "i2", "2026-10-01", "2026-10-04"),
    edge("e2", "i1", "2026-10-01", "2026-10-03"),
    edge("e2", "i2", "2026-10-01", "2026-10-05"),
  ];
  const key = (ps: ReversalEdge[]) => ps.map((p) => `${p.expenseId}-${p.incomeId}`).sort();
  assert.deepEqual(key(matchReversalPairs(crossed)), ["e1-i1", "e2-i2"]);
  assert.deepEqual(key(matchReversalPairs([...crossed].reverse())), ["e1-i1", "e2-i2"]);
  assert.deepEqual(
    matchReversalPairs([
      edge("e1", "i1", "2026-10-05", "2026-10-04"),
      edge("e2", "i2", "2026-10-05", "2026-10-13"),
    ]),
    [],
  );
});

test("el saldo no cambia con el grupo de reverso", () => {
  const plain = [
    row({ amountMinor: 300000 }),
    row({ type: "income", amountMinor: 250000 }),
  ];
  const grouped = plain.map((r) => ({ ...r, reversalGroupId: "g1" }));
  const sum = (rs: LedgerRow[]) => rs.reduce((s, r) => s + balanceDelta(r), BigInt(100000));
  assert.equal(sum(plain), sum(grouped));
  assert.equal(sum(grouped), BigInt(50000));
});
