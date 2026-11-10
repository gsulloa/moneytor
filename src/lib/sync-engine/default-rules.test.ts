import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCategorizer } from "./categorize.ts";
import type { CategoryRef } from "./categorize.ts";
import { DEFAULT_RULES_CONFIG, DEFAULT_SYNC_RULES } from "./default-rules.ts";

const cats: CategoryRef[] = [
  { id: "co", name: "Comida", kind: "expense", archived: false },
  { id: "pc", name: "Por categorizar", kind: "expense", archived: false },
  { id: "ic", name: "Impuestos y cotizaciones", kind: "expense", archived: false },
];

test("DEFAULT_RULES_CONFIG es igual a rules.example.json", () => {
  const json = JSON.parse(readFileSync("scripts/bank-sync/rules.example.json", "utf8"));
  assert.deepEqual(DEFAULT_RULES_CONFIG, json);
});

test("DEFAULT_SYNC_RULES trae las 11 reglas", () => {
  assert.equal(DEFAULT_SYNC_RULES.length, 11);
});

test("las reglas por defecto categorizan una glosa de España", () => {
  const c = buildCategorizer({ categories: cats, history: [], rules: DEFAULT_SYNC_RULES });
  assert.equal(
    c.categorize("expense", "RECIBO TGSS. COTIZACION R.E.AUTONOMOS").name,
    "Impuestos y cotizaciones",
  );
});
