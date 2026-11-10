import assert from "node:assert/strict";
import { test } from "node:test";
import { signedAmountToMinor } from "./amount.ts";

function minor(v: unknown, cur: "EUR" | "CLP" = "EUR"): number | null {
  const r = signedAmountToMinor(v, cur);
  return r.ok ? r.minor : null;
}

test("convierte importes con signo", () => {
  assert.equal(minor(-1800.00), -180000);
  assert.equal(minor(24.95), 2495);
  assert.equal(minor(0.1 + 0.2), 30);
  assert.equal(minor(100), 10000);
  assert.equal(minor(0.01), 1);
  assert.equal(minor(-0.01), -1);
  assert.equal(minor(-1234567.89), -123456789);
  assert.equal(minor(0), 0);
});

test("-0 normaliza a 0", () => {
  const r = signedAmountToMinor(-0, "EUR");
  assert.ok(r.ok);
  assert.ok(Object.is(r.minor, 0));
});

test("rechaza decimales de más y valores inválidos", () => {
  assert.equal(minor(1.005), null);
  assert.equal(minor(1e21), null);
  for (const v of [NaN, Infinity, "24,95", null]) assert.equal(minor(v), null);
  const r = signedAmountToMinor(1.005, "EUR");
  assert.ok(!r.ok && r.error.includes("más de 2 decimales"));
});

test("moneda sin decimales", () => {
  assert.equal(minor(1500, "CLP"), 1500);
  assert.equal(minor(1500.5, "CLP"), null);
});
