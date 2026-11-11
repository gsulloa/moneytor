import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerNameVariants, sanitizeNoteForPrompt } from "./sanitize.ts";

const OWNER = "Juana Pérez Soto";

test("ownerNameVariants: null o vacío", () => {
  assert.deepEqual(ownerNameVariants(null), []);
  assert.deepEqual(ownerNameVariants("  "), []);
});

test("ownerNameVariants: incluye el nombre completo, sin tildes, largas primero", () => {
  const v = ownerNameVariants(OWNER);
  assert.ok(v.includes(OWNER));
  assert.ok(v.includes("Juana Perez Soto"));
  for (let i = 1; i < v.length; i++) assert.ok(v[i - 1].length >= v[i].length);
});

test("traspaso al titular", () => {
  assert.equal(
    sanitizeNoteForPrompt("TRASPASO A JUANA PEREZ SOTO", ownerNameVariants(OWNER)),
    "TRASPASO A [titular]",
  );
});

test("terceros se reemplazan por [persona]", () => {
  assert.equal(
    sanitizeNoteForPrompt("TRANSFERENCIA A PEDRO GONZALEZ", ownerNameVariants(OWNER)),
    "TRANSFERENCIA A [persona]",
  );
});

test("transferencia a terceros (no es persona) queda igual", () => {
  assert.equal(
    sanitizeNoteForPrompt("TRANSFERENCIA A TERCEROS", ownerNameVariants(OWNER)),
    "TRANSFERENCIA A TERCEROS",
  );
});

test("PII estructurada se enmascara", () => {
  const out = sanitizeNoteForPrompt(
    "PAGO 11.111.111-1 TARJETA 4111 1111 1111 1111 ES9121000418450200051332 ana@example.com",
    [],
  );
  for (const bad of [
    "11.111.111-1",
    "11111111",
    "4111 1111 1111 1111",
    "ES9121000418450200051332",
    "ana@example.com",
  ]) {
    assert.ok(!out.includes(bad), `no debe contener ${bad}: ${out}`);
  }
});
