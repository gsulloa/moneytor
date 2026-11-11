import assert from "node:assert/strict";
import { test } from "node:test";
import type { CategoryRef, HistoryRow } from "../../../src/lib/sync-engine/categorize.ts";
import { buildPrompt, codexJsonSchema, selectExamples } from "./prompt.ts";
import type { SuggestItem } from "./prompt.ts";

const U1 = "11111111-aaaa-4bbb-8ccc-000000000001";
const U2 = "22222222-aaaa-4bbb-8ccc-000000000002";
const U3 = "33333333-aaaa-4bbb-8ccc-000000000003";
const U4 = "44444444-aaaa-4bbb-8ccc-000000000004";
const U5 = "55555555-aaaa-4bbb-8ccc-000000000005";

const cats: CategoryRef[] = [
  { id: U1, name: "Transporte", kind: "expense", archived: false },
  { id: U2, name: "Supermercado", kind: "expense", archived: false },
  { id: U3, name: "Antigua", kind: "expense", archived: true },
  { id: U4, name: "Por categorizar", kind: "expense", archived: false },
  { id: U5, name: "Sueldo", kind: "income", archived: false },
];

const h = (note: string, categoryId: string, count: number, lastAt = "2026-01-10"): HistoryRow => ({
  note,
  type: categoryId === U5 ? "income" : "expense",
  categoryId,
  count,
  lastAt,
});

test("selectExamples: deduplica por merchantKey", () => {
  const out = selectExamples([h("UBER TRIP 123", U1, 2), h("UBER TRIP 456", U1, 1)], cats);
  assert.equal(out.length, 1);
  assert.equal(out[0].note, "UBER TRIP 123");
});

test("selectExamples: prioriza el total mayor", () => {
  const out = selectExamples([h("LIDER EXPRESS", U2, 1), h("UBER TRIP", U1, 5)], cats);
  assert.equal(out[0].note, "UBER TRIP");
});

test("selectExamples: excluye archivadas, Por categorizar y otro kind", () => {
  const out = selectExamples(
    [
      h("COMERCIO UNO", U3, 3),
      h("COMERCIO DOS", U4, 3),
      { ...h("COMERCIO TRES", U1, 3), type: "income" },
      h("COMERCIO CUATRO", U1, 1),
    ],
    cats,
  );
  assert.deepEqual(
    out.map((e) => e.note),
    ["COMERCIO CUATRO"],
  );
});

test("selectExamples: respeta max", () => {
  const out = selectExamples([h("AAA BBB", U1, 1), h("CCC DDD", U1, 1), h("EEE FFF", U1, 1)], cats, 2);
  assert.equal(out.length, 2);
});

const items: SuggestItem[] = [
  { id: "aaaaaaaa-1111-4111-8111-111111111111", type: "expense", note: "UBER TRIP 98765 12345", occurredAt: "2026-01-15" },
  { id: "bbbbbbbb-2222-4222-8222-222222222222", type: "expense", note: "TRASPASO A JUANA PEREZ SOTO", occurredAt: "2026-01-15" },
  { id: "cccccccc-3333-4333-8333-333333333333", type: "income", note: "ABONO 11.111.111-1 ana@example.com", occurredAt: "2026-01-16" },
];

test("payload: claves exactas y sin montos ni fechas", () => {
  const { payload, prompt } = buildPrompt({
    items,
    categories: cats,
    history: [h("UBER TRIP 1", U1, 3)],
    ownerName: "Juana Pérez Soto",
  });
  assert.deepEqual(Object.keys(payload).sort(), ["categories", "examples", "items"]);
  for (const i of payload.items) assert.deepEqual(Object.keys(i).sort(), ["kind", "note", "ref"]);
  for (const e of payload.examples) assert.deepEqual(Object.keys(e).sort(), ["category", "kind", "note"]);
  for (const c of payload.categories) assert.deepEqual(Object.keys(c).sort(), ["kind", "name", "ref"]);
  assert.ok(prompt.includes(JSON.stringify(payload)));
  assert.ok(!prompt.includes("2026-01-15"));
  assert.ok(!prompt.includes("2026-01-16"));
  assert.ok(!JSON.stringify(payload).includes("occurredAt"));
});

test("sin PII ni titular en glosas de ítems y ejemplos", () => {
  const { prompt } = buildPrompt({
    items: [
      { id: "x", type: "expense", note: "PAGO 11.111.111-1 123456789012 TRASPASO A JUANA PEREZ SOTO", occurredAt: "2026-01-01" },
      { id: "y", type: "expense", note: "TARJETA 4111 1111 1111 1111 ana@example.com", occurredAt: "2026-01-01" },
    ],
    categories: cats,
    history: [h("TRASPASO A JUANA PÉREZ SOTO 11.111.111-1", U1, 4), h("CARGO ana@example.com", U2, 2)],
    ownerName: "Juana Pérez Soto",
  });
  const lower = prompt.toLowerCase();
  for (const bad of [
    "11.111.111-1",
    "111111111",
    "123456789012",
    "4111 1111 1111 1111",
    "ana@example.com",
    "juana",
    "perez",
    "pérez",
    "soto",
  ]) {
    assert.ok(!lower.includes(bad.toLowerCase()), `no debe contener ${bad}`);
  }
  assert.ok(prompt.includes("[titular]"));
});

test("sin UUIDs, refs correctos y categorías excluidas", () => {
  const { prompt, refs, payload } = buildPrompt({
    items,
    categories: cats,
    history: [],
    ownerName: "Juana Pérez Soto",
  });
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(prompt));
  assert.ok(prompt.includes("[titular]"));
  assert.ok(prompt.includes("t1"));
  assert.ok(prompt.includes("c1"));
  assert.equal(refs.items.get("t1")?.id, items[0].id);
  const names = payload.categories.map((c) => c.name);
  assert.ok(!names.includes("Antigua"));
  assert.ok(!names.includes("Por categorizar"));
  assert.equal(refs.categories.size, 3);
});

test("mask se aplica tras el saneamiento", () => {
  const { payload } = buildPrompt({
    items: [{ id: "x", type: "expense", note: "TIENDA SECRETA", occurredAt: "2026-01-01" }],
    categories: cats,
    history: [],
    ownerName: null,
    mask: (s) => s.replace("SECRETA", "***"),
  });
  assert.equal(payload.items[0].note, "TIENDA ***");
});

test("codexJsonSchema: estricto y sin $schema", () => {
  const schema = codexJsonSchema() as {
    $schema?: unknown;
    additionalProperties: boolean;
    properties: { suggestions: { items: { additionalProperties: boolean; required: string[] } } };
  };
  assert.equal(schema.$schema, undefined);
  assert.equal(schema.additionalProperties, false);
  const it = schema.properties.suggestions.items;
  assert.equal(it.additionalProperties, false);
  assert.deepEqual([...it.required].sort(), ["categoryRef", "confidence", "ownTransfer", "reason", "ref"]);
});
