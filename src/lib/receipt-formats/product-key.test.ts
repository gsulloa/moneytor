import assert from "node:assert/strict";
import { test } from "node:test";
import { PRODUCT_KEY_MAX, productKey } from "./product-key.ts";

test("normaliza mayúsculas y conserva el tamaño", () => {
  assert.equal(productKey("Leche Entera 1L"), "LECHE ENTERA 1L");
  assert.equal(productKey("LECHE ENTERA 1,5L"), "LECHE ENTERA 1 5L");
  assert.notEqual(productKey("LECHE ENTERA 1L"), productKey("LECHE ENTERA 1,5L"));
});

test("quita diacríticos: Ñ llega como N", () => {
  assert.equal(productKey("PIÑA"), "PINA");
  assert.equal(productKey("PINA"), "PINA");
  assert.equal(productKey("CAFÉ MOLIDO"), "CAFE MOLIDO");
});

test("colapsa espacios y puntuación", () => {
  assert.equal(productKey("  yogur   griego x6 "), "YOGUR GRIEGO X6");
  assert.equal(productKey("PATATAS 2 KG."), "PATATAS 2 KG");
});

test("recorta a 120 caracteres sin espacio final", () => {
  const k = productKey("ab ".repeat(100));
  assert.ok(k.length <= PRODUCT_KEY_MAX);
  assert.equal(k, k.trim());
  assert.equal(productKey("%&/"), "");
});
