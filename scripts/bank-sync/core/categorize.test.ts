import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCategorizer, parseRules } from "./categorize.ts";
import type { CategoryRef, HistoryRow } from "./categorize.ts";
import { merchantKey } from "./text.ts";

const cats: CategoryRef[] = [
  { id: "tr", name: "Transporte", kind: "expense", archived: false },
  { id: "co", name: "Comida", kind: "expense", archived: false },
  { id: "ar", name: "Vieja", kind: "expense", archived: true },
  { id: "pc", name: "Por categorizar", kind: "expense", archived: false },
  { id: "su", name: "Sueldo", kind: "income", archived: false },
];
const hist = (over: Partial<HistoryRow>): HistoryRow => ({
  note: "UBER TRIP 1234",
  type: "expense",
  categoryId: "tr",
  count: 1,
  lastAt: "2026-01-01",
  ...over,
});
function rules(json: unknown) {
  const r = parseRules(JSON.stringify(json));
  assert.equal(r.ok, true);
  return r.ok ? r.rules : [];
}

test("el historial gana sobre las reglas", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [hist({})],
    rules: rules({ rules: [{ pattern: "UBER", category: "Comida" }] }),
  });
  assert.deepEqual(c.categorize("expense", "UBER TRIP 4471"), {
    via: "historial",
    categoryId: "tr",
    name: "Transporte",
  });
});

test("gana la categoría más frecuente y el empate se decide por lastAt", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [
      hist({ categoryId: "tr", count: 1 }),
      hist({ categoryId: "co", count: 3, note: "UBER TRIP 9" }),
    ],
    rules: [],
  });
  assert.equal(c.categorize("expense", "UBER TRIP 1").categoryId, "co");
  const tie = buildCategorizer({
    categories: cats,
    history: [
      hist({ categoryId: "tr", lastAt: "2026-01-01" }),
      hist({ categoryId: "co", lastAt: "2026-02-01" }),
    ],
    rules: [],
  });
  assert.equal(tie.categorize("expense", "UBER TRIP").categoryId, "co");
});

test("el historial de income no aplica a expense", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [hist({ type: "income", categoryId: "su", note: "ACME SPA" })],
    rules: [],
  });
  assert.equal(c.categorize("expense", "ACME SPA").via, "respaldo");
  assert.equal(c.categorize("income", "ACME SPA").categoryId, "su");
});

test("archivadas y Por categorizar se ignoran en el historial", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [hist({ categoryId: "ar" }), hist({ categoryId: "pc", note: "JUMBO LAS CONDES" })],
    rules: [],
  });
  assert.equal(c.categorize("expense", "UBER TRIP").via, "respaldo");
  assert.equal(c.categorize("expense", "JUMBO LAS CONDES").via, "respaldo");
});

test("gana la primera regla que calza y se respeta kind", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [],
    rules: rules({
      rules: [
        { pattern: "ACME", category: "Sueldo", kind: "income" },
        { pattern: "ACME|JUMBO", category: "Comida" },
        { pattern: "JUMBO", category: "Transporte" },
      ],
    }),
  });
  assert.deepEqual(c.categorize("expense", "compra jumbo"), {
    via: "regla",
    categoryId: "co",
    name: "Comida",
  });
  assert.equal(c.categorize("income", "ABONO ACME").categoryId, "su");
  assert.equal(c.categorize("expense", "ABONO ACME").categoryId, "co");
});

test("una regla con categoría inexistente se ignora y deja warning", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [],
    rules: rules({ rules: [{ pattern: "CINE", category: "Ocio" }] }),
  });
  assert.equal(c.categorize("expense", "CINE HOYTS").via, "respaldo");
  c.categorize("expense", "CINE HOYTS");
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0], /«CINE».*«Ocio».*gasto/);
});

test("respaldo cuando nada aplica", () => {
  const c = buildCategorizer({ categories: cats, history: [], rules: [] });
  assert.deepEqual(c.categorize("income", "algo"), {
    via: "respaldo",
    categoryId: null,
    name: "Por categorizar",
  });
});

test("parseRules rechaza regex inválido, JSON roto y claves extra", () => {
  const bad = parseRules(JSON.stringify({ rules: [{ pattern: "(", category: "X" }] }));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /Regla 1/);
  const broken = parseRules("{ no");
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.match(broken.error, /rules\.json inválido/);
  const extra = parseRules(JSON.stringify({ rules: [{ pattern: "a", category: "b", foo: 1 }] }));
  assert.equal(extra.ok, false);
});

test("parseRules: fx opcional, mezclado con los defaults y validado", () => {
  const base = parseRules(JSON.stringify({ rules: [] }));
  assert.equal(base.ok, true);
  if (base.ok) assert.equal(base.fx.size, 3);
  const extra = parseRules(
    JSON.stringify({ rules: [], fx: { "CLP/GBP": { min: 900, max: 1500 } } }),
  );
  assert.equal(extra.ok, true);
  if (extra.ok) assert.equal(extra.fx.size, 4);
  const bad = parseRules(JSON.stringify({ rules: [], fx: { "CLP/USD": { min: 1300, max: 700 } } }));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /fx/);
});

test("el historial generaliza entre glosas del mismo comercio", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [hist({ note: "COMPRA NACIONAL JUMBO LAS CONDES 0012345", categoryId: "co" })],
    rules: [],
  });
  assert.deepEqual(c.categorize("expense", "TRANSACCION CONTACTLESS EN JUMBO, SANTIAGO"), {
    via: "historial",
    categoryId: "co",
    name: "Comida",
  });
});

test("UBER EATS y UBER TRIP no comparten historial", () => {
  const c = buildCategorizer({
    categories: cats,
    history: [
      hist({ note: "UBER *EATS 1", categoryId: "co" }),
      hist({ note: "UBER *TRIP 2", categoryId: "tr" }),
    ],
    rules: [],
  });
  assert.equal(c.categorize("expense", "UBER EATS 999").categoryId, "co");
  assert.equal(c.categorize("expense", "UBER TRIP 999").categoryId, "tr");
});

test("keyOf permite medir con merchantKey", () => {
  const history = [hist({ note: "JUMBO LAS CONDES", categoryId: "co" })];
  const old = buildCategorizer({ categories: cats, history, rules: [], keyOf: merchantKey });
  assert.equal(old.categorize("expense", "JUMBO PROVIDENCIA").via, "respaldo");
  const now = buildCategorizer({ categories: cats, history, rules: [] });
  assert.equal(now.categorize("expense", "JUMBO PROVIDENCIA").via, "historial");
});
