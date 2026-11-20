import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDonutSegments,
  buildPeriodSummary,
  donutSegmentKey,
  type DonutSegment,
  groupBalancesByCurrency,
  orderRingCategories,
  parseCurrencyCookie,
  pickDashboardCurrency,
  sharePercent,
  type PeriodSummaryRow,
} from "./dashboard.ts";
import type { AccountListItem } from "./accounts.ts";
import type { CategoryOption } from "./transactions.ts";

const acc = (
  id: string,
  currency: "CLP" | "USD",
  balanceMinor: number,
  archived = false,
): AccountListItem => ({
  id,
  name: id,
  type: "bank",
  currency,
  initialBalanceMinor: 0,
  balanceMinor,
  archived,
  hasTransactions: true,
});

const row = (
  currency: "CLP" | "USD",
  type: "income" | "expense",
  name: string | null,
  amountMinor: number,
  typeTotalMinor: number,
): PeriodSummaryRow => ({
  currency,
  type,
  categoryId: name,
  categoryName: name,
  categoryColor: null,
  categoryIcon: null,
  amountMinor,
  typeTotalMinor,
});

test("sharePercent", () => {
  assert.equal(sharePercent(BigInt(25000), BigInt(33000)), 75);
  assert.equal(sharePercent(BigInt(8000), BigInt(33000)), 24);
  assert.equal(sharePercent(BigInt(1), BigInt(3)), 33);
  assert.equal(sharePercent(BigInt(5), BigInt(0)), 0);
});

test("groupBalancesByCurrency", () => {
  const groups = groupBalancesByCurrency([
    acc("a", "CLP", 100000),
    acc("b", "CLP", -5000),
    acc("c", "USD", 13750),
    acc("d", "CLP", 999, true),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.currency, g.totalMinor, g.accounts.length]),
    [
      ["CLP", BigInt(95000), 2],
      ["USD", BigInt(13750), 1],
    ],
  );
  assert.deepEqual(groupBalancesByCurrency([]), []);
});

test("buildPeriodSummary scenario", () => {
  const out = buildPeriodSummary([
    row("USD", "expense", "Comida", 1250, 1250),
    row("CLP", "income", "Sueldo", 1500000, 1500000),
    row("CLP", "expense", "Comida", 25000, 33000),
    row("CLP", "expense", "Transporte", 8000, 33000),
  ]);
  assert.deepEqual(
    out.map((s) => s.currency),
    ["CLP", "USD"],
  );
  const [clp, usd] = out;
  assert.equal(clp.incomeMinor, BigInt(1500000));
  assert.equal(clp.expenseMinor, BigInt(33000));
  assert.equal(clp.netMinor, BigInt(1467000));
  assert.deepEqual(
    clp.topExpenses.map((e) => [e.name, e.percent]),
    [
      ["Comida", 75],
      ["Transporte", 24],
    ],
  );
  assert.equal(clp.otherExpenses, null);
  assert.equal(usd.incomeMinor, BigInt(0));
  assert.equal(usd.expenseMinor, BigInt(1250));
  assert.equal(usd.netMinor, BigInt(-1250));
  assert.deepEqual(
    usd.topExpenses.map((e) => [e.name, e.percent]),
    [["Comida", 100]],
  );
});

test("buildPeriodSummary top N", () => {
  const amounts = [10, 20, 30, 40, 50, 60, 70];
  const rows = amounts.map((a) => row("CLP", "expense", `Cat ${a}`, a, 280));
  const [clp] = buildPeriodSummary(rows, 5);
  assert.equal(clp.topExpenses.length, 5);
  assert.equal(clp.expenses.length, 7);
  assert.deepEqual(clp.otherExpenses, { count: 2, amountMinor: BigInt(30), percent: 10 });
});

test("buildPeriodSummary null category", () => {
  const [clp] = buildPeriodSummary([row("CLP", "expense", null, 100, 100)]);
  assert.equal(clp.topExpenses[0].name, "Sin categoría");
});

test("buildDonutSegments", () => {
  const amounts = [10, 20, 30, 40, 50, 60, 70];
  const rows = amounts.map((a) => row("CLP", "expense", `Cat ${a}`, a, 280));
  const [clp] = buildPeriodSummary(rows);
  const seg = buildDonutSegments(clp);
  assert.equal(seg.length, 6);
  assert.equal(seg[0].name, "Cat 70");
  assert.equal(seg[5].isOther, true);
  assert.equal(seg[5].key, "other");
  assert.equal(seg[5].amountMinor, 30);
  assert.equal(seg[0].percent, 25);
  assert.equal(seg[5].percent, 10);

  const [two] = buildPeriodSummary([
    row("CLP", "expense", "A", 60, 100),
    row("CLP", "expense", "B", 40, 100),
  ]);
  assert.equal(buildDonutSegments(two).length, 2);
  assert.equal(buildDonutSegments(two).some((s) => s.isOther), false);
  assert.deepEqual(buildDonutSegments(two).map((s) => s.percent), [60, 40]);
  assert.deepEqual(buildDonutSegments(undefined), []);
});

const cat = (id: string, name: string, kind: "expense" | "income" = "expense", archived = false): CategoryOption => ({
  id,
  name,
  kind,
  color: null,
  icon: null,
  archived,
});

test("orderRingCategories", () => {
  const [clp] = buildPeriodSummary([
    row("CLP", "expense", "b", 500, 800),
    row("CLP", "expense", "c", 300, 800),
  ]);
  const cats = [cat("a", "a"), cat("b", "b"), cat("c", "c"), cat("d", "d"), cat("i", "i", "income"), cat("z", "z", "expense", true)];
  const { items, overflow } = orderRingCategories(cats, clp.expenses);
  assert.deepEqual(items.map((c) => c.id), ["b", "c", "a", "d"]);
  assert.equal(overflow, false);

  const many = Array.from({ length: 13 }, (_, i) => cat(`k${i}`, `Cat ${String(i).padStart(2, "0")}`));
  const r = orderRingCategories(many, []);
  assert.equal(r.items.length, 11);
  assert.equal(r.overflow, true);
});

test("pickDashboardCurrency", () => {
  const [clp, usd] = buildPeriodSummary([
    row("CLP", "expense", "A", 1000, 1000),
    row("USD", "expense", "A", 2000, 2000),
  ]);
  const base = { activeCurrencies: ["CLP", "USD"], firstActiveCurrency: "CLP", summary: [clp, usd] };
  assert.equal(pickDashboardCurrency({ ...base, requested: "JPY" }), "JPY");
  assert.equal(pickDashboardCurrency({ ...base, requested: null }), "USD");
  assert.equal(pickDashboardCurrency({ ...base, requested: null, summary: [] }), "CLP");
  assert.equal(pickDashboardCurrency({ ...base, requested: null, activeCurrencies: ["CLP"] }), "CLP");
  const tie = buildPeriodSummary([row("USD", "expense", "A", 5, 5), row("CLP", "expense", "A", 5, 5)]);
  assert.equal(pickDashboardCurrency({ ...base, requested: null, summary: tie }), "CLP");
});

test("pickDashboardCurrency precedence URL > cookie > default", () => {
  const [clp, usd] = buildPeriodSummary([
    row("CLP", "expense", "A", 1000, 1000),
    row("USD", "expense", "A", 2000, 2000),
  ]);
  const base = { activeCurrencies: ["CLP", "USD"], firstActiveCurrency: "CLP", summary: [clp, usd] };
  assert.equal(pickDashboardCurrency({ ...base, requested: "EUR", remembered: "USD" }), "EUR");
  assert.equal(pickDashboardCurrency({ ...base, requested: null, remembered: "CLP" }), "CLP");
  assert.equal(pickDashboardCurrency({ ...base, requested: null, remembered: "EUR" }), "USD");
  assert.equal(pickDashboardCurrency({ ...base, requested: null, remembered: null }), "USD");
});

test("parseCurrencyCookie", () => {
  assert.equal(parseCurrencyCookie("EUR"), "EUR");
  for (const bad of ["eur", "EURO", "", undefined, null]) {
    assert.equal(parseCurrencyCookie(bad), null);
  }
});

test("donutSegmentKey", () => {
  const seg = (key: string, isOther = false): DonutSegment => ({
    key, name: key, color: null, isOther, amountMinor: 1, percent: 1, approximate: false,
  });
  const segments = [seg("a"), seg("none"), seg("other", true)];
  assert.equal(donutSegmentKey("a", segments), "a");
  assert.equal(donutSegmentKey(null, segments), "none");
  assert.equal(donutSegmentKey("z", segments), "other");
  assert.equal(donutSegmentKey("z", segments.slice(0, 2)), null);
});
