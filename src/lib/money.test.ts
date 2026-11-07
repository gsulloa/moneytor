import { test } from "node:test";
import assert from "node:assert/strict";
import {
  displayExponent,
  formatMinorForInput,
  formatMoney,
  formatSignedMoney,
  parseMoneyInput,
} from "./money.ts";

const INVALID = "Monto inválido. Usa el formato 100.000 o 1.234,56.";
const ok = (minor: number) => ({ ok: true, minor });
const err = (error: string) => ({ ok: false, error });
const nbsp = (s: string) => s.replace(/ /g, " ");

test("parse CLP", () => {
  assert.deepEqual(parseMoneyInput("100.000", "CLP"), ok(100000));
  assert.deepEqual(parseMoneyInput("100000", "CLP"), ok(100000));
  assert.deepEqual(parseMoneyInput("1.234", "CLP"), ok(1234));
  assert.deepEqual(parseMoneyInput("$ 5.000", "CLP"), ok(5000));
  assert.deepEqual(parseMoneyInput("-50.000", "CLP", { allowNegative: true }), ok(-50000));
  assert.deepEqual(parseMoneyInput("-50.000", "CLP"), err("El monto no puede ser negativo."));
  assert.deepEqual(parseMoneyInput("1,5", "CLP"), err("CLP no admite decimales."));
  const zero = parseMoneyInput("-0", "CLP", { allowNegative: true });
  assert.deepEqual(zero, ok(0));
  assert.ok(zero.ok && Object.is(zero.minor, 0));
});

test("parse USD", () => {
  assert.deepEqual(parseMoneyInput("1.234,56", "USD"), ok(123456));
  assert.deepEqual(parseMoneyInput("1234.56", "USD"), ok(123456));
  assert.deepEqual(parseMoneyInput("12.5", "USD"), ok(1250));
  assert.deepEqual(parseMoneyInput("0,05", "USD"), ok(5));
  assert.deepEqual(parseMoneyInput("1,234", "USD"), err("USD admite hasta 2 decimales."));
});

test("parse invalid and empty", () => {
  for (const v of ["abc", "1.23.4", "--5", "5-", "1.2345", "1,2,3"]) {
    assert.deepEqual(parseMoneyInput(v, "CLP", { allowNegative: true }), err(INVALID), v);
  }
  assert.deepEqual(parseMoneyInput("", "CLP"), err("Ingresa un monto."));
  assert.deepEqual(parseMoneyInput("  ", "CLP"), err("Ingresa un monto."));
});

test("parse limit", () => {
  assert.deepEqual(parseMoneyInput("9007199254740992", "CLP"), err("Monto demasiado grande."));
});

test("format", () => {
  assert.equal(nbsp(formatMoney(100000, "CLP")), "$100.000");
  assert.equal(nbsp(formatMoney(123456, "USD")), "US$1.234,56");
  assert.ok(formatMoney(0, "EUR").includes("0,00"));
  assert.equal(formatMinorForInput(123456, "USD"), "1234,56");
  assert.equal(formatMinorForInput(-5, "CLP"), "-5");
  assert.equal(formatMinorForInput(5, "USD"), "0,05");
});

test("round trip", () => {
  for (const c of ["USD", "CLP"] as const) {
    for (const m of [0, 5, 123456, -99]) {
      assert.deepEqual(
        parseMoneyInput(formatMinorForInput(m, c), c, { allowNegative: true }),
        ok(m),
        `${m} ${c}`,
      );
    }
  }
});

test("format con moneda fuera de la tabla no lanza", () => {
  assert.equal(displayExponent("CLP"), 0);
  assert.equal(displayExponent("COP"), 2); // la tabla ISO manda sobre ICU (COP=0)
  assert.equal(displayExponent("JPY"), 0); // fuera de la tabla: exponente de Intl
  assert.equal(displayExponent("XYZ"), 2); // código desconocido bien formado
  assert.equal(displayExponent("ab"), 2); // Intl lo rechaza
  assert.equal(nbsp(formatMoney(123456, "XYZ")), "XYZ 1.234,56");
  assert.equal(nbsp(formatMoney(1235, "JPY")), "JPY 1.235");
  assert.equal(nbsp(formatMoney(100, "ab")), "1,00 ab"); // fallback genérico
  assert.ok(nbsp(formatMoney(-5, "XYZ")).includes("0,05"));
  assert.equal(formatMinorForInput(123456, "XYZ"), "1234,56");
});

test("formatSignedMoney", () => {
  assert.equal(formatSignedMoney(1800, "CLP"), "+" + formatMoney(1800, "CLP"));
  assert.equal(formatSignedMoney(BigInt(-500), "CLP"), "−" + formatMoney(500, "CLP"));
  assert.equal(formatSignedMoney(0, "CLP"), formatMoney(0, "CLP"));
  assert.equal(formatSignedMoney(1325, "USD"), "+" + formatMoney(1325, "USD"));
  assert.ok(formatSignedMoney(1800, "CLP").startsWith("+$"));
  assert.ok(formatSignedMoney(BigInt(-500), "CLP").startsWith("−$"));
});
