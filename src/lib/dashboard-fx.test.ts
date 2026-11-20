import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDonutSegments } from "./dashboard.ts";
import {
  formatUnconvertedMovements,
  summarizeCategorySpend,
  summarizePeriodTotals,
  type CategorySpendGroup,
} from "./dashboard-fx.ts";
import { buildFxTable } from "./fx-rates.ts";

const g = (
  cat: string,
  currency: string,
  month: string,
  minor: number,
  count = 1,
  type: "income" | "expense" = "expense",
): CategorySpendGroup => ({
  type,
  categoryId: cat,
  categoryName: cat,
  categoryColor: null,
  categoryIcon: null,
  currency,
  month,
  minor: BigInt(minor),
  count,
});

const eurClp = buildFxTable([
  { from: "EUR", to: "CLP", month: "2026-10", fromMajor: "100", toMajor: "110000" },
]);

test("multicurrency aggregation to CLP", () => {
  const v = summarizeCategorySpend("CLP", [
    g("Comida", "CLP", "2026-10", 10000),
    g("Comida", "EUR", "2026-10", 1200),
    g("Transporte", "USD", "2026-10", 500),
  ], eurClp);
  assert.equal(v.expenseMinor, BigInt(28162));
  assert.deepEqual(v.expenses.map((e) => [e.name, e.amountMinor, e.percent]), [
    ["Comida", 23200, 82],
    ["Transporte", 4962, 17],
  ]);
  assert.equal(v.expenses[0].approximate, true);
  assert.deepEqual(v.expenses[0].originals, [
    { currency: "CLP", minor: 10000 },
    { currency: "EUR", minor: 1200 },
  ]);
  assert.deepEqual(
    v.fxUsed.map((f) => [f.from, f.source, f.month, f.rate]),
    [
      ["EUR", "month", "2026-10", "1100.000000"],
      ["USD", "fallback", null, v.fxUsed[1].rate],
    ],
  );
  assert.equal(v.unconvertedCount, 0);
});

test("inverted pair (target EUR)", () => {
  const v = summarizeCategorySpend("EUR", [g("Comida", "CLP", "2026-10", 110000)], eurClp);
  assert.equal(v.expenses[0].amountMinor, 10000);
  assert.equal(v.fxUsed[0].source, "month");
});

test("previous month", () => {
  const t = buildFxTable([
    { from: "EUR", to: "CLP", month: "2026-09", fromMajor: "100", toMajor: "110000" },
  ]);
  const v = summarizeCategorySpend("CLP", [g("A", "EUR", "2026-11", 1000)], t);
  assert.equal(v.fxUsed[0].source, "previous_month");
  assert.equal(v.fxUsed[0].month, "2026-09");
});

test("later month is not used: fallback", () => {
  const t = buildFxTable([
    { from: "EUR", to: "CLP", month: "2026-12", fromMajor: "100", toMajor: "110000" },
  ]);
  const v = summarizeCategorySpend("CLP", [g("A", "EUR", "2026-11", 1000)], t);
  assert.equal(v.fxUsed[0].source, "fallback");
  assert.equal(v.fxUsed[0].month, null);
  assert.equal(v.expenses[0].amountMinor, 10993);
});

test("no rate", () => {
  const v = summarizeCategorySpend("CLP", [
    g("Viaje", "GBP", "2026-10", 5000, 3),
    g("Comida", "CLP", "2026-10", 100),
  ], eurClp);
  assert.equal(v.unconvertedCount, 3);
  assert.deepEqual(v.expenses.map((e) => e.name), ["Comida"]);
  assert.equal(v.expenseMinor, BigInt(100));
  assert.deepEqual(v.fxUsed, []);
});

test("uncategorized across months", () => {
  const none = (month: string, minor: number): CategorySpendGroup => ({
    ...g("x", "CLP", month, minor),
    categoryId: null,
    categoryName: null,
  });
  const v = summarizeCategorySpend("CLP", [none("2026-09", 100), none("2026-10", 250)], eurClp);
  assert.equal(v.expenses.length, 1);
  assert.equal(v.expenses[0].name, "Sin categoría");
  assert.equal(v.expenses[0].amountMinor, 350);
});

test("top and others", () => {
  const groups = Array.from({ length: 7 }, (_, i) => g(`C${i}`, "CLP", "2026-10", 1000 - i * 10));
  groups[6] = g("C6", "EUR", "2026-10", 1);
  groups[5] = g("C5", "EUR", "2026-10", 2);
  const v = summarizeCategorySpend("CLP", groups, eurClp);
  assert.equal(v.topExpenses.length, 5);
  assert.equal(v.otherExpenses?.count, 2);
  const segs = buildDonutSegments(v);
  assert.equal(segs[segs.length - 1].isOther, true);
  assert.equal(segs[segs.length - 1].approximate, true);
  assert.equal(segs[0].approximate, false);
});

test("empty", () => {
  const v = summarizeCategorySpend("CLP", [], eurClp);
  assert.equal(v.expenseMinor, BigInt(0));
  assert.deepEqual(v.expenses, []);
  assert.deepEqual(v.topExpenses, []);
  assert.equal(v.otherExpenses, null);
});

const baseExpenses = () => [
  g("Comida", "CLP", "2026-10", 10000),
  g("Comida", "EUR", "2026-10", 1200),
  g("Transporte", "USD", "2026-10", 500),
];

test("totals convert income and expense to CLP", () => {
  const t = summarizePeriodTotals("CLP", [
    g("Sueldo", "CLP", "2026-10", 500000, 1, "income"),
    g("Freelance", "EUR", "2026-10", 1000, 1, "income"),
    ...baseExpenses(),
  ], eurClp);
  assert.equal(t.incomeMinor, BigInt(511000));
  assert.equal(t.expenseMinor, BigInt(28162));
  assert.deepEqual(t.fxUsed.map((f) => [f.from, f.source]), [
    ["EUR", "month"],
    ["USD", "fallback"],
  ]);
  assert.equal(t.unconvertedCount, 0);
});

test("totals expense matches donut", () => {
  const groups = [g("Sueldo", "EUR", "2026-10", 1000, 1, "income"), ...baseExpenses()];
  assert.equal(
    summarizePeriodTotals("CLP", groups, eurClp).expenseMinor,
    summarizeCategorySpend("CLP", groups, eurClp).expenseMinor,
  );
});

test("income groups do not affect the donut", () => {
  const a = summarizeCategorySpend("CLP", baseExpenses(), eurClp);
  const b = summarizeCategorySpend("CLP", [
    g("Sueldo", "EUR", "2026-10", 1000, 1, "income"),
    ...baseExpenses(),
  ], eurClp);
  assert.equal(a.expenseMinor, b.expenseMinor);
  assert.deepEqual(a.expenses, b.expenses);
});

test("totals same currency: exact, no fx", () => {
  const t = summarizePeriodTotals("CLP", [
    g("Sueldo", "CLP", "2026-10", 1000, 1, "income"),
    g("Comida", "CLP", "2026-10", 400),
  ], eurClp);
  assert.equal(t.incomeMinor, BigInt(1000));
  assert.equal(t.expenseMinor, BigInt(400));
  assert.deepEqual(t.fxUsed, []);
});

test("totals without rate", () => {
  const t = summarizePeriodTotals("CLP", [
    g("Sueldo", "GBP", "2026-10", 1000, 2, "income"),
    g("Comida", "GBP", "2026-10", 500, 3),
    g("Comida", "CLP", "2026-10", 100),
  ], eurClp);
  assert.equal(t.unconvertedCount, 5);
  assert.equal(t.incomeMinor, BigInt(0));
  assert.equal(t.expenseMinor, BigInt(100));
});

test("totals previous month and inverted pair", () => {
  const t = summarizePeriodTotals("EUR", [g("Sueldo", "CLP", "2026-11", 110000, 1, "income")], eurClp);
  assert.equal(t.incomeMinor, BigInt(10000));
  assert.equal(t.fxUsed[0].source, "previous_month");
});

test("formatUnconvertedMovements", () => {
  assert.equal(formatUnconvertedMovements(0), null);
  assert.equal(formatUnconvertedMovements(1), "1 movimiento sin tasa");
  assert.equal(formatUnconvertedMovements(4), "4 movimientos sin tasa");
});

test("totals empty", () => {
  const t = summarizePeriodTotals("CLP", [], eurClp);
  assert.equal(t.incomeMinor, BigInt(0));
  assert.equal(t.expenseMinor, BigInt(0));
  assert.deepEqual(t.fxUsed, []);
});
