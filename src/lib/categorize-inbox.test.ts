import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMerchantGroups,
  categorizeInputSchema,
  countPending,
  toAiSuggestion,
  type PendingGroupRow,
  type RawSuggestion,
} from "./categorize-inbox.ts";
import { buildMovimientosHref, parseTransactionSearchParams } from "./transactions.ts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

function row(over: Partial<PendingGroupRow>): PendingGroupRow {
  return { type: "expense", note: "X", count: 1, ids: [U1], ...over };
}

test("merges notes that share a merchant key", () => {
  const groups = buildMerchantGroups([
    row({ note: "UBER TRIP 123", ids: [U1] }),
    row({ note: "UBER TRIP 456", ids: [U2] }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "UBER TRIP");
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].ids, [U1, U2]);
});

test("merges notes of the same merchant with different prefixes and cities", () => {
  const groups = buildMerchantGroups([
    row({ note: "COMPRA NACIONAL JUMBO LAS CONDES 001", ids: [U1] }),
    row({ note: "JUMBO PROVIDENCIA", ids: [U2] }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "JUMBO");
  assert.equal(groups[0].count, 2);
});

test("income and expense never share a group", () => {
  const groups = buildMerchantGroups([
    row({ type: "expense", note: "ACME", ids: [U1] }),
    row({ type: "income", note: "ACME", ids: [U2] }),
  ]);
  assert.equal(groups.length, 0);
  const two = buildMerchantGroups([
    row({ type: "expense", note: "ACME", count: 2 }),
    row({ type: "income", note: "ACME", count: 2 }),
  ]);
  assert.equal(two.length, 2);
});

test("null notes and notes without merchant key are excluded but counted", () => {
  const rows = [
    row({ note: null, count: 3 }),
    row({ note: "12 34", count: 4 }),
    row({ note: "SHOP", count: 2 }),
  ];
  const groups = buildMerchantGroups(rows);
  assert.deepEqual(groups.map((g) => g.label), ["SHOP"]);
  assert.equal(countPending(rows), 9);
});

test("maxIds truncates ids but keeps the real count", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const [g] = buildMerchantGroups([row({ note: "SHOP", count: 5, ids })], { maxIds: 3 });
  assert.equal(g.ids.length, 3);
  assert.equal(g.count, 5);
});

test("sorts by count desc and applies limit", () => {
  const groups = buildMerchantGroups(
    [
      row({ note: "BBB", count: 2 }),
      row({ note: "AAA", count: 2 }),
      row({ note: "CCC", count: 5 }),
    ],
    { limit: 2 },
  );
  assert.deepEqual(groups.map((g) => g.label), ["CCC", "AAA"]);
});

test("categorizeInputSchema dedupes and validates", () => {
  const ok = categorizeInputSchema.parse({
    transactionIds: [U1, U1.toUpperCase(), U2],
    categoryId: U1,
  });
  assert.deepEqual(ok.transactionIds, [U1, U2]);
  const many = Array.from({ length: 201 }, () => U1);
  assert.equal(categorizeInputSchema.safeParse({ transactionIds: many, categoryId: U1 }).success, false);
  assert.equal(categorizeInputSchema.safeParse({ transactionIds: [], categoryId: U1 }).success, false);
  assert.equal(categorizeInputSchema.safeParse({ transactionIds: ["nope"], categoryId: U1 }).success, false);
  assert.equal(
    categorizeInputSchema.safeParse({ transactionIds: [U1], categoryId: U1, extra: 1 }).success,
    false,
  );
});

test("category=none maps to the uncategorized filter", () => {
  const { filters } = parseTransactionSearchParams({ category: "none" });
  assert.deepEqual(filters, { uncategorized: true });
  assert.equal(buildMovimientosHref({ uncategorized: true }), "/movimientos?category=none");
});

const rawAi = (over: Partial<RawSuggestion> = {}): RawSuggestion => ({
  suggestedCategoryId: U1,
  suggestionConfidence: "high",
  suggestionReason: "Coincide con un ejemplo",
  suggestionFlag: null,
  ...over,
});

test("toAiSuggestion: categoría válida del mismo kind", () => {
  const valid = new Map([[U1, "expense" as const]]);
  assert.deepEqual(toAiSuggestion(rawAi(), "expense", valid), {
    categoryId: U1,
    confidence: "high",
    reason: "Coincide con un ejemplo",
    ownTransfer: false,
  });
});

test("toAiSuggestion: otro kind o categoría ausente → null", () => {
  assert.equal(toAiSuggestion(rawAi(), "expense", new Map([[U1, "income" as const]])), null);
  assert.equal(toAiSuggestion(rawAi(), "expense", new Map()), null);
});

test("toAiSuggestion: own_transfer", () => {
  const r = toAiSuggestion(
    rawAi({ suggestedCategoryId: null, suggestionFlag: "own_transfer" }),
    "expense",
    new Map(),
  );
  assert.equal(r?.ownTransfer, true);
  assert.equal(r?.categoryId, null);
});

test("toAiSuggestion: confianza desconocida → null", () => {
  const valid = new Map([[U1, "expense" as const]]);
  assert.equal(toAiSuggestion(rawAi({ suggestionConfidence: "x" }), "expense", valid), null);
  assert.equal(toAiSuggestion(rawAi({ suggestionConfidence: null }), "expense", valid), null);
});
