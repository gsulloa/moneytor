import assert from "node:assert/strict";
import { test } from "node:test";
import { createRedactor, maskTail, personNameVariants, sanitizeJson, sanitizeText } from "./sanitize.ts";

test("maskTail deja los últimos 4", () => {
  assert.equal(maskTail("000123454321"), "****4321");
  assert.equal(maskTail("123"), "****");
});

test("sanitizeText enmascara RUT, tarjetas, números largos y emails", () => {
  assert.equal(sanitizeText("rut 12.345.678-9 fin"), "rut ****6789 fin");
  assert.equal(sanitizeText("rut 12345678-9"), "rut ****6789");
  assert.equal(sanitizeText("tarjeta 5412 0000 1111 8765"), "tarjeta ****8765");
  assert.equal(sanitizeText("cta 000123454321"), "cta ****4321");
  assert.equal(sanitizeText("mail juana@example.com ok"), "mail [email] ok");
});

test("sanitizeText no toca fechas ni montos", () => {
  for (const s of ["2026-10-15", "20261015", "15.990", "10000000"]) {
    assert.equal(sanitizeText(s), s);
  }
});

test("valores registrados: secreto → ***, PII → enmascarada", () => {
  const r = createRedactor();
  r.addSecret("hunter22xyz");
  r.addPii("Juana Pérez Soto", "12.345.678-9");
  assert.equal(r.text("clave HUNTER22XYZ"), "clave ***");
  assert.equal(r.text("hola Juana Pérez Soto"), "hola [redactado]");
  assert.equal(r.text("rut 123456789"), "rut ****6789");
  r.addSecret("abc");
  assert.equal(r.text("abc"), "abc");
});

test("allow deja pasar valores propios del usuario pero enmascara otros emails", () => {
  const r = createRedactor();
  r.allow("gabriel@example.com");
  assert.equal(
    r.text("usuario gabriel@example.com y otro@banco.cl"),
    "usuario gabriel@example.com y [email]",
  );
});

test("sanitizeJson redacta claves sensibles y convierte bigint", () => {
  const out = sanitizeJson({
    password: "x",
    holder: { name: "Juana" },
    rut: "12.345.678-9",
    numeroCuenta: 123456789012,
    name: "Cuenta Corriente",
    amount: BigInt(15),
    nested: [{ token: "t", note: "ok" }],
  }) as Record<string, unknown>;
  assert.equal(out.password, "[redactado]");
  assert.deepEqual(out.holder, { name: "[redactado]" });
  assert.equal(out.rut, "****6789");
  assert.equal(out.numeroCuenta, "****9012");
  assert.equal(out.name, "Cuenta Corriente");
  assert.equal(out.amount, "15");
  assert.deepEqual(out.nested, [{ token: "[redactado]", note: "ok" }]);
});

test("personNameVariants genera iniciales, apellidos y versiones sin tildes", () => {
  const lower = personNameVariants("Juana Pérez Soto").map((v) => v.toLowerCase());
  for (const expected of ["j perez", "j. pérez", "pérez soto", "perez", "soto"]) {
    assert.ok(lower.includes(expected), expected);
  }
  assert.deepEqual(personNameVariants("Cuenta 1234"), []);
  assert.deepEqual(personNameVariants("Juana"), []);
});

test("addPii de un nombre oculta variantes abreviadas por palabra completa", () => {
  const r = createRedactor();
  r.addPii("Juana Pérez Soto");
  assert.equal(
    r.text("TRANSFERENCIA A 12.345.678-9 J PEREZ"),
    "TRANSFERENCIA A ****6789 [redactado]",
  );
  assert.equal(r.text("PAGO A PEREZ SOTO"), "PAGO A [redactado]");
  assert.equal(r.text("SOTOMAYOR"), "SOTOMAYOR");
});

test("sanitizeText enmascara IBAN sin tocar texto en mayúsculas", () => {
  assert.equal(sanitizeText("IBAN ES91 2100 0418 4502 0005 4242"), "IBAN ****4242");
  assert.equal(sanitizeText("ES9121000418450200054242"), "****4242");
  assert.equal(sanitizeText("TRASPASO A:WISE CHILE SPA"), "TRASPASO A:WISE CHILE SPA");
  assert.equal(sanitizeText("PAGO ABCD EFGH IJKL MNOP"), "PAGO ABCD EFGH IJKL MNOP");
});
