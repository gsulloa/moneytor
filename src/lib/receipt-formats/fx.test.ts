import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFxRate, formatFxRateOn, implicitRateMicro } from "./fx.ts";

test("implicitRateMicro: CLP por euro", () => {
  assert.equal(
    implicitRateMicro({
      txMinor: 47141,
      txCurrency: "CLP",
      receiptMinor: 4209,
      receiptCurrency: "EUR",
    }),
    1120004752,
  );
});

test("implicitRateMicro: half-up", () => {
  const base = { txCurrency: "CLP", receiptCurrency: "CLP" };
  assert.equal(implicitRateMicro({ ...base, txMinor: 1, receiptMinor: 3 }), 333333);
  assert.equal(implicitRateMicro({ ...base, txMinor: 2, receiptMinor: 3 }), 666667);
});

test("implicitRateMicro: misma moneda y exponentes inversos", () => {
  assert.equal(
    implicitRateMicro({
      txMinor: 4209,
      txCurrency: "EUR",
      receiptMinor: 4209,
      receiptCurrency: "EUR",
    }),
    1_000_000,
  );
  assert.equal(
    implicitRateMicro({
      txMinor: 100,
      txCurrency: "EUR",
      receiptMinor: 1120,
      receiptCurrency: "CLP",
    }),
    893,
  );
});

test("implicitRateMicro: null con entradas inválidas", () => {
  const base = { txMinor: 100, txCurrency: "CLP", receiptMinor: 100, receiptCurrency: "EUR" };
  assert.equal(implicitRateMicro({ ...base, receiptMinor: 0 }), null);
  assert.equal(implicitRateMicro({ ...base, txMinor: -1 }), null);
  assert.equal(implicitRateMicro({ ...base, txMinor: 1.5 }), null);
});

test("formatFxRate y formatFxRateOn", () => {
  assert.equal(formatFxRate(1120004752, "EUR", "CLP"), "1 € = 1.120 CLP");
  assert.equal(formatFxRate(1118500000, "EUR", "CLP"), "1 € = 1.118,5 CLP");
  assert.equal(
    formatFxRateOn(1120004752, "EUR", "CLP", "2026-01-05"),
    "1 € = 1.120 CLP el 05-01-2026",
  );
});
