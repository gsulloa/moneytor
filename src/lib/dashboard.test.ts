import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPeriodSummary,
  groupBalancesByCurrency,
  sharePercent,
  type PeriodSummaryRow,
} from "./dashboard.ts";
import type { AccountListItem } from "./accounts.ts";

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
  assert.deepEqual(clp.otherExpenses, { count: 2, amountMinor: BigInt(30), percent: 10 });
});

test("buildPeriodSummary null category", () => {
  const [clp] = buildPeriodSummary([row("CLP", "expense", null, 100, 100)]);
  assert.equal(clp.topExpenses[0].name, "Sin categoría");
});
