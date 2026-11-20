import assert from "node:assert/strict";
import { test } from "node:test";
import type { CategoryRef, HistoryRow } from "../../../src/lib/sync-engine/categorize.ts";
import { merchantKey, merchantName } from "../../../src/lib/sync-engine/text.ts";
import { measureHistory } from "./measure.ts";

const categories: CategoryRef[] = [
  { id: "co", name: "Comida", kind: "expense", archived: false },
  { id: "tr", name: "Transporte", kind: "expense", archived: false },
];
const row = (note: string, categoryId: string, count: number): HistoryRow => ({
  note,
  type: "expense",
  categoryId,
  count,
  lastAt: "2026-01-01",
});
const history = [
  row("JUMBO LAS CONDES", "co", 2),
  row("JUMBO PROVIDENCIA", "co", 1),
  row("UBER TRIP 1", "tr", 1),
  row("UBER TRIP 2", "tr", 1),
];

test("merchantName cubre al menos tanto como merchantKey, con precisión 1", () => {
  const before = measureHistory({ categories, history, keyOf: merchantKey });
  const after = measureHistory({ categories, history, keyOf: merchantName });
  assert.equal(before.transactions, 5);
  assert.equal(before.covered, 4); // JUMBO PROVIDENCIA no tiene vecino con la misma clave vieja
  assert.equal(after.covered, 5);
  assert.ok(after.coverage >= before.coverage);
  assert.equal(after.precision, 1);
});
