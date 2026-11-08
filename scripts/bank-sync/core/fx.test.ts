import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FX_BANDS,
  buildFxBands,
  formatRate,
  fxConfigSchema,
  fxPairKey,
  impliedRate,
} from "./fx.ts";

const clp = (n: number) => ({ amountMinor: n, currency: "CLP" });
const usd = (n: number) => ({ amountMinor: n, currency: "USD" });

test("impliedRate: CLP/USD con exponentes distintos y ambas orientaciones", () => {
  const r = impliedRate(DEFAULT_FX_BANDS, clp(400000), usd(40000))!;
  assert.equal(r.pair, "CLP/USD");
  assert.ok(Math.abs(r.rate - 1000) < 0.001);
  assert.equal(r.inBand, true);
  const inv = impliedRate(DEFAULT_FX_BANDS, usd(40000), clp(400000))!;
  assert.equal(inv.pair, r.pair);
  assert.equal(inv.rate, r.rate);
  assert.equal(inv.inBand, true);
});

test("impliedRate: fuera de banda", () => {
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(1000), usd(40000))!.inBand, false);
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(1200000), usd(40000))!.inBand, false);
  // 750: cae en banda, por eso hace falta que "el fuerte único gane".
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(300000), usd(40000))!.inBand, true);
});

test("impliedRate: límites inclusivos", () => {
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(70000), usd(10000))!.inBand, true);
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(69999), usd(10000))!.inBand, false);
});

test("impliedRate: EUR/USD", () => {
  const r = impliedRate(DEFAULT_FX_BANDS, { amountMinor: 9200, currency: "EUR" }, usd(10000))!;
  assert.equal(r.pair, "EUR/USD");
  assert.ok(Math.abs(r.rate - 0.92) < 1e-9);
  assert.equal(r.inBand, true);
});

test("impliedRate: par no listado o misma moneda → null", () => {
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(1000), { amountMinor: 1, currency: "GBP" }), null);
  assert.equal(impliedRate(DEFAULT_FX_BANDS, clp(1000), clp(1000)), null);
});

test("buildFxBands: la orientación del usuario reemplaza al default", () => {
  const bands = buildFxBands({ "USD/CLP": { min: 0.0005, max: 0.002 } });
  assert.equal(bands.get(fxPairKey("CLP", "USD"))!.pair, "USD/CLP");
  assert.equal(bands.size, 3);
  const r = impliedRate(bands, clp(400000), usd(40000))!;
  assert.ok(Math.abs(r.rate - 0.001) < 0.000001);
  assert.equal(r.inBand, true);
});

test("fxConfigSchema: valida", () => {
  const b = { min: 1, max: 2 };
  assert.equal(fxConfigSchema.safeParse({ "USD/USD": b }).success, false);
  assert.equal(fxConfigSchema.safeParse({ "CLP/USD": { min: 1300, max: 700 } }).success, false);
  assert.equal(fxConfigSchema.safeParse({ "CLP/USD": b, "USD/CLP": b }).success, false);
  assert.equal(fxConfigSchema.safeParse({ "clp/usd": b }).success, false);
  assert.equal(fxConfigSchema.safeParse({ "CLP/USD": { min: 1, max: 2, x: 1 } }).success, false);
  assert.equal(fxConfigSchema.safeParse({ "CLP/GBP": { min: 900, max: 1500 } }).success, true);
});

test("formatRate", () => {
  assert.equal(formatRate({ rate: 400000 / 400.00, pair: "CLP/USD" }), "1.000 CLP/USD");
  assert.equal(formatRate({ rate: 0.92, pair: "EUR/USD" }), "0,92 EUR/USD");
});
