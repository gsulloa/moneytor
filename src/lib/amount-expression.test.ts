import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAmountKey,
  evaluateAmountExpression,
  expressionHasOperator,
  formatAmountExpression,
  trimIncompleteExpression,
} from "./amount-expression.ts";

test("evalúa sumas y restas es-CL", () => {
  assert.deepEqual(evaluateAmountExpression("1500+300", "CLP"), { ok: true, minor: 1800 });
  assert.deepEqual(evaluateAmountExpression("12,5+0,75", "USD"), { ok: true, minor: 1325 });
  assert.deepEqual(evaluateAmountExpression("1.500+300", "CLP"), { ok: true, minor: 1800 });
  assert.deepEqual(evaluateAmountExpression("1.234,56-0,56", "USD"), { ok: true, minor: 123400 });
  assert.deepEqual(evaluateAmountExpression("1500 + 300", "CLP"), { ok: true, minor: 1800 });
  assert.deepEqual(evaluateAmountExpression("1500−300", "CLP"), { ok: true, minor: 1200 });
});

test("cero o negativo", () => {
  for (const e of ["1500-2000", "0", "500-500"]) {
    assert.deepEqual(evaluateAmountExpression(e, "CLP"), { ok: false, error: "El monto debe ser mayor a 0." });
  }
});

test("decimales por moneda", () => {
  assert.deepEqual(evaluateAmountExpression("12,5", "CLP"), { ok: false, error: "CLP no admite decimales." });
  assert.deepEqual(evaluateAmountExpression("1,234", "USD"), { ok: false, error: "USD admite hasta 2 decimales." });
});

test("desborde", () => {
  assert.deepEqual(evaluateAmountExpression("9007199254740991", "CLP"), {
    ok: true,
    minor: Number.MAX_SAFE_INTEGER,
  });
  assert.deepEqual(evaluateAmountExpression("9007199254740991+1", "CLP"), {
    ok: false,
    error: "Monto demasiado grande.",
  });
  assert.deepEqual(evaluateAmountExpression("9007199254740992", "CLP"), {
    ok: false,
    error: "Monto demasiado grande.",
  });
});

test("entrada inválida", () => {
  assert.deepEqual(evaluateAmountExpression("", "CLP"), { ok: false, error: "Ingresa un monto." });
  for (const e of ["+5", "5++3", "5+"]) {
    assert.deepEqual(evaluateAmountExpression(e, "CLP"), { ok: false, error: "Expresión inválida." });
  }
  assert.deepEqual(evaluateAmountExpression("abc", "CLP"), {
    ok: false,
    error: "Monto inválido. Usa el formato 100.000 o 1.234,56.",
  });
});

test("trimIncompleteExpression", () => {
  assert.equal(trimIncompleteExpression("1500+"), "1500");
  assert.equal(trimIncompleteExpression("12,"), "12");
  assert.equal(trimIncompleteExpression("1500+,"), "1500");
});

test("applyAmountKey", () => {
  assert.equal(applyAmountKey("", "0", "CLP"), "0");
  assert.equal(applyAmountKey("0", "5", "CLP"), "5");
  assert.equal(applyAmountKey("1500", "+", "CLP"), "1500+");
  assert.equal(applyAmountKey("1500+", "-", "CLP"), "1500-");
  assert.equal(applyAmountKey("", "+", "CLP"), "");
  assert.equal(applyAmountKey("12", ",", "CLP"), "12");
  assert.equal(applyAmountKey("", ",", "USD"), "0,");
  assert.equal(applyAmountKey("12,5", ",", "USD"), "12,5");
  assert.equal(applyAmountKey("12,50", "1", "USD"), "12,50");
  assert.equal(applyAmountKey("12+0", "3", "CLP"), "12+3");
  assert.equal(applyAmountKey("12,", "+", "USD"), "12+");
  assert.equal(applyAmountKey("1500+", "backspace", "CLP"), "1500");
  const long = "1".repeat(40);
  assert.equal(applyAmountKey(long, "1", "CLP"), long);
  assert.equal(applyAmountKey(long, "backspace", "CLP"), long.slice(0, -1));
});

test("formatAmountExpression y expressionHasOperator", () => {
  assert.equal(formatAmountExpression("1500+300"), "1.500 + 300");
  assert.equal(formatAmountExpression("1234567,5-20"), "1.234.567,5 − 20");
  assert.equal(formatAmountExpression("12,"), "12,");
  assert.equal(formatAmountExpression(""), "");
  assert.equal(expressionHasOperator("1+2"), true);
  assert.equal(expressionHasOperator("12"), false);
});
