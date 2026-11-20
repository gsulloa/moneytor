import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyImportCategorySuggestions,
  applyNormalizedCategorySuggestions,
  buildSuggestionCategorizer,
  compactHistory,
  suggestCategoryId,
  suggestImportCategories,
} from "./category-suggestions.ts";
import type { ImportRowPayload, NormalizedRow } from "./import.ts";
import type { CategoryRef, HistoryRow } from "./sync-engine/categorize.ts";

const cats: CategoryRef[] = [
  { id: "tr", name: "Transporte", kind: "expense", archived: false },
  { id: "co", name: "Comida", kind: "expense", archived: false },
  { id: "pc", name: "Por categorizar", kind: "expense", archived: false },
  { id: "su", name: "Sueldo", kind: "income", archived: false },
];
const hist = (over: Partial<HistoryRow>): HistoryRow => ({
  note: "JUMBO",
  type: "expense",
  categoryId: "co",
  count: 1,
  lastAt: "2026-01-01",
  ...over,
});
const payload = (over: Partial<ImportRowPayload>): ImportRowPayload => ({
  line: 2,
  date: "2026-03-01",
  type: "expense",
  account: "Banco",
  toAccount: null,
  category: null,
  amountMinor: 1000,
  amountInMinor: null,
  currency: "CLP",
  toCurrency: null,
  note: "PAGO EN JUMBO",
  ...over,
});

test("compactHistory fusiona por comercio, suma y respeta limit", () => {
  const rows = [
    hist({ note: "COMPRA JUMBO LAS CONDES 001", count: 2, lastAt: "2026-01-05" }),
    hist({ note: "JUMBO PROVIDENCIA", count: 3, lastAt: "2026-02-01" }),
    hist({ note: "123", count: 9 }),
    hist({ note: "UBER TRIP 1", categoryId: "tr", count: 1 }),
  ];
  const out = compactHistory(rows);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    note: "JUMBO",
    type: "expense",
    categoryId: "co",
    count: 5,
    lastAt: "2026-02-01",
  });
  assert.equal(compactHistory(rows, 1).length, 1);
});

test("un categorizador con historial compacto coincide con el original", () => {
  const h = [hist({ note: "COMPRA NACIONAL JUMBO LAS CONDES 0012345", count: 2 })];
  const glosa = "TRANSACCION CONTACTLESS EN JUMBO, SANTIAGO";
  const a = buildSuggestionCategorizer(cats, h).categorize("expense", glosa);
  const b = buildSuggestionCategorizer(cats, compactHistory(h)).categorize("expense", glosa);
  assert.equal(a.categoryId, "co");
  assert.deepEqual(a, b);
});

test("suggestCategoryId usa reglas, ignora notas vacías y categorías no permitidas", () => {
  const c = buildSuggestionCategorizer(cats, []);
  assert.equal(suggestCategoryId(c, "expense", "UBER TRIP 123", new Set(["tr"])), "tr");
  assert.equal(suggestCategoryId(c, "expense", "   ", new Set(["tr"])), null);
  assert.equal(suggestCategoryId(c, "expense", "UBER TRIP 123", new Set(["co"])), null);
});

test("suggestImportCategories ignora transferencias, filas con categoría y sin nota", () => {
  const c = buildSuggestionCategorizer(cats, [hist({})]);
  const out = suggestImportCategories(
    [
      payload({ line: 2 }),
      payload({ line: 3, type: "transfer", toAccount: "Otra", toCurrency: "CLP" }),
      payload({ line: 4, category: "Comida" }),
      payload({ line: 5, note: null }),
    ],
    c,
  );
  assert.deepEqual(out, [{ line: 2, category: "Comida" }]);
});

test("applyImportCategorySuggestions solo rellena categorías null", () => {
  const out = applyImportCategorySuggestions(
    [payload({ line: 2 }), payload({ line: 3, category: "Otra" })],
    [
      { line: 2, category: "Comida" },
      { line: 3, category: "Comida" },
    ],
  );
  assert.equal(out[0].category, "Comida");
  assert.equal(out[1].category, "Otra");
});

test("applyNormalizedCategorySuggestions marca categorySuggested", () => {
  const display = {
    date: "",
    type: "",
    account: "",
    toAccount: "",
    category: "",
    amount: "",
    note: "",
  };
  const rows: NormalizedRow[] = [
    { line: 2, payload: payload({ line: 2 }), errors: [], display },
    { line: 3, payload: payload({ line: 3, category: "Otra" }), errors: [], display },
    { line: 4, payload: null, errors: ["x"], display },
  ];
  const out = applyNormalizedCategorySuggestions(rows, [
    { line: 2, category: "Comida" },
    { line: 3, category: "Comida" },
    { line: 4, category: "Comida" },
  ]);
  assert.equal(out[0].payload?.category, "Comida");
  assert.equal(out[0].display.category, "Comida");
  assert.equal(out[0].categorySuggested, true);
  assert.equal(out[1].payload?.category, "Otra");
  assert.equal(out[1].categorySuggested, undefined);
  assert.equal(out[2].payload, null);
});
