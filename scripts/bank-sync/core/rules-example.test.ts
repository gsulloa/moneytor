import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCategorizer, parseRules } from "./categorize.ts";
import type { CategoryRef } from "./categorize.ts";
import { fxPairKey } from "./fx.ts";

const cats: CategoryRef[] = [
  { id: "co", name: "Comida", kind: "expense", archived: false },
  { id: "tr", name: "Transporte", kind: "expense", archived: false },
  { id: "oc", name: "Ocio", kind: "expense", archived: false },
  { id: "sa", name: "Salud", kind: "expense", archived: false },
  { id: "pc", name: "Por categorizar", kind: "expense", archived: false },
  { id: "su", name: "Sueldo", kind: "income", archived: false },
];

function categorizer() {
  const parsed = parseRules(readFileSync("scripts/bank-sync/rules.example.json", "utf8"));
  assert.equal(parsed.ok, true);
  assert.ok(parsed.ok);
  return buildCategorizer({ categories: cats, history: [], rules: parsed.rules });
}

test("rules.example.json parsea y categoriza glosas típicas", () => {
  const c = categorizer();
  const name = (type: "expense" | "income", d: string) => c.categorize(type, d).name;
  assert.equal(name("expense", "UBER EATS SANTIAGO"), "Comida");
  assert.equal(name("expense", "UBER TRIP 4471"), "Transporte");
  assert.equal(name("expense", "PEAJE AUTOPISTA CENTRAL"), "Transporte");
  assert.equal(name("expense", "APPLE.COM/BILL"), "Ocio");
  assert.equal(name("expense", "FARMACIA CRUZ VERDE 221"), "Salud");
  assert.equal(name("income", "ABONO REMUNERACION ACME"), "Sueldo");
  // \b evita que TAG calce dentro de INSTAGRAM.
  const insta = c.categorize("expense", "COMPRA INSTAGRAM ADS");
  assert.equal(insta.via, "respaldo");
  assert.deepEqual(c.warnings, []);
});

test("rules.example.json trae las bandas fx por defecto", () => {
  const parsed = parseRules(readFileSync("scripts/bank-sync/rules.example.json", "utf8"));
  assert.ok(parsed.ok);
  assert.equal(parsed.fx.size, 3);
  assert.deepEqual(parsed.fx.get(fxPairKey("CLP", "USD")), {
    pair: "CLP/USD",
    numerator: "CLP",
    denominator: "USD",
    min: 700,
    max: 1300,
  });
});
