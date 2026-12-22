import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FX_BANDS,
  buildFxBands,
  formatRate,
  fxConfigSchema,
  fxPairKey,
  fxHistoryMedian,
  impliedRate,
  mapFxHistoryRow,
  narrowFxBands,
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

test("mapFxHistoryRow: acepta números y strings; descarta lo inválido", () => {
  assert.deepEqual(mapFxHistoryRow({ lo: "CLP", hi: "EUR", median: "1100.5", n: "4" }), {
    lo: "CLP",
    hi: "EUR",
    median: 1100.5,
    count: 4,
  });
  assert.deepEqual(mapFxHistoryRow({ lo: "CLP", hi: "USD", median: 950, n: 3 }), {
    lo: "CLP",
    hi: "USD",
    median: 950,
    count: 3,
  });
  const bad = [
    { lo: "clp", hi: "EUR", median: 1, n: 1 },
    { lo: "EUR", hi: "CLP", median: 1, n: 1 },
    { lo: "CLP", hi: "CLP", median: 1, n: 1 },
    { lo: "CLP", hi: "EUR", median: 0, n: 1 },
    { lo: "CLP", hi: "EUR", median: "abc", n: 1 },
    { lo: "CLP", hi: "EUR", median: 1, n: 0 },
    { lo: "CLP", hi: "EUR", median: 1, n: 1.5 },
    { lo: 1, hi: "EUR", median: 1, n: 1 },
  ];
  for (const r of bad) assert.equal(mapFxHistoryRow(r), null, JSON.stringify(r));
});

test("fxHistoryMedian: orientación de la banda y mínimo de observaciones", () => {
  const hist = [{ lo: "CLP", hi: "EUR", median: 1100, count: 5 }];
  assert.equal(fxHistoryMedian(DEFAULT_FX_BANDS, hist, "CLP", "EUR"), 1100);
  assert.equal(fxHistoryMedian(DEFAULT_FX_BANDS, hist, "EUR", "CLP"), 1100);
  const inverted = buildFxBands({ "EUR/CLP": { min: 0.0007, max: 0.0013 } });
  assert.equal(fxHistoryMedian(inverted, hist, "CLP", "EUR"), 1 / 1100);
  assert.equal(fxHistoryMedian(DEFAULT_FX_BANDS, [{ ...hist[0], count: 2 }], "CLP", "EUR"), null);
  assert.equal(fxHistoryMedian(DEFAULT_FX_BANDS, undefined, "CLP", "EUR"), null);
  assert.equal(fxHistoryMedian(DEFAULT_FX_BANDS, hist, "CLP", "USD"), null);
});

test("narrowFxBands: ±5 % de la mediana, intersectado con la base", () => {
  const narrowed = narrowFxBands(DEFAULT_FX_BANDS, [
    { lo: "CLP", hi: "EUR", median: 1100, count: 3 },
  ]);
  const band = narrowed.get("CLP|EUR")!;
  assert.ok(Math.abs(band.min - 1045) < 1e-6);
  assert.ok(Math.abs(band.max - 1155) < 1e-6);
  assert.equal(band.pair, "CLP/EUR");
  // Par sin historial: intacto.
  assert.deepEqual(narrowed.get("CLP|USD"), DEFAULT_FX_BANDS.get("CLP|USD"));
  // Mediana en el borde de la base: se intersecta (máx. de la base).
  const edge = narrowFxBands(DEFAULT_FX_BANDS, [{ lo: "CLP", hi: "EUR", median: 1440, count: 4 }]);
  assert.equal(edge.get("CLP|EUR")!.max, 1450);
  // Intersección vacía: se deja la base.
  const empty = narrowFxBands(DEFAULT_FX_BANDS, [{ lo: "CLP", hi: "EUR", median: 5000, count: 9 }]);
  assert.deepEqual(empty.get("CLP|EUR"), DEFAULT_FX_BANDS.get("CLP|EUR"));
  // Historial insuficiente: intacto.
  const few = narrowFxBands(DEFAULT_FX_BANDS, [{ lo: "CLP", hi: "EUR", median: 1100, count: 2 }]);
  assert.deepEqual(few.get("CLP|EUR"), DEFAULT_FX_BANDS.get("CLP|EUR"));
});
