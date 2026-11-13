import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFxTable,
  convertMinor,
  formatFallbackDate,
  formatFxMonth,
  formatFxUsed,
  formatUnconvertedCount,
  parseMajorMicro,
  pickFxRate,
  summarizeBudgetSpend,
  type FxMonthRow,
} from "./budget-fx.ts";
import { fallbackFxSums } from "./fx-fallback.ts";

function row(
  from: string,
  to: string,
  month: string,
  fromMajor: string,
  toMajor: string,
): FxMonthRow {
  return { from, to, month, fromMajor, toMajor };
}

function must<T>(v: T | null): T {
  assert.notEqual(v, null);
  return v as T;
}

test("parseMajorMicro", () => {
  assert.equal(parseMajorMicro("1120.5"), BigInt(1120500000));
  assert.equal(parseMajorMicro("100"), BigInt(100000000));
  assert.equal(parseMajorMicro("0.000893"), BigInt(893));
  assert.throws(() => parseMajorMicro("abc"));
  assert.throws(() => parseMajorMicro("1.1234567"));
});

test("promedio ponderado, no simple", () => {
  const t = buildFxTable([
    row("EUR", "CLP", "2026-10", "100", "110000"),
    row("CLP", "EUR", "2026-10", "22800", "20"),
  ]);
  const r = must(pickFxRate(t, "EUR", "CLP", "2026-10"));
  assert.equal(convertMinor(BigInt(12000), r), BigInt(132800));
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(12000), count: 1 }],
    t,
  );
  assert.equal(s.fxUsed[0].rate, "1106.666667");
});

test("mes con tasas", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-10", "100", "112000")]);
  const r = must(pickFxRate(t, "EUR", "CLP", "2026-10"));
  assert.equal(r.month, "2026-10");
  assert.equal(r.source, "month");
});

test("mes sin tasas cae en el anterior, nunca en uno posterior", () => {
  const t = buildFxTable([
    row("EUR", "CLP", "2026-08", "100", "110000"),
    row("EUR", "CLP", "2026-10", "100", "112000"),
  ]);
  const a = must(pickFxRate(t, "EUR", "CLP", "2026-09"));
  assert.equal(a.month, "2026-08");
  assert.equal(a.source, "previous_month");
  const b = must(pickFxRate(t, "EUR", "CLP", "2026-12"));
  assert.equal(b.month, "2026-10");
  assert.equal(b.source, "previous_month");
  const only10 = buildFxTable([row("EUR", "CLP", "2026-10", "100", "112000")]);
  assert.equal(pickFxRate(only10, "EUR", "CLP", "2026-09"), null);
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "EUR", month: "2026-09", minor: BigInt(1000), count: 1 }],
    only10,
  );
  assert.equal(s.fxUsed[0].source, "fallback");
});

test("sin tasas en absoluto (moneda fuera del respaldo)", () => {
  const s = summarizeBudgetSpend(
    "CLP",
    [
      { currency: "CLP", month: "2026-10", minor: BigInt(5000), count: 2 },
      { currency: "GBP", month: "2026-10", minor: BigInt(2000), count: 3 },
    ],
    buildFxTable([]),
  );
  assert.deepEqual(s, {
    spentMinor: 5000,
    spentNativeMinor: 5000,
    spentConvertedMinor: 0,
    unconvertedCount: 3,
    fxUsed: [],
  });
});

test("par invertido", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-10", "100", "112000")]);
  const r = must(pickFxRate(t, "CLP", "EUR", "2026-10"));
  assert.equal(convertMinor(BigInt(112000), r), BigInt(10000));
  const s = summarizeBudgetSpend(
    "EUR",
    [{ currency: "CLP", month: "2026-10", minor: BigInt(112000), count: 1 }],
    t,
  );
  assert.deepEqual(s.fxUsed[0], {
    from: "CLP",
    to: "EUR",
    rate: "0.000893",
    inverseRate: "1120.000000",
    month: "2026-10",
    source: "month",
  });
  assert.equal(formatFxUsed(s.fxUsed[0]), "EUR→CLP 1.120 · oct 2026");
});

test("semana que cruza dos meses", () => {
  const t = buildFxTable([
    row("EUR", "CLP", "2026-09", "10", "11000"),
    row("EUR", "CLP", "2026-10", "10", "11200"),
  ]);
  const s = summarizeBudgetSpend(
    "CLP",
    [
      { currency: "EUR", month: "2026-09", minor: BigInt(1000), count: 1 },
      { currency: "EUR", month: "2026-10", minor: BigInt(1000), count: 1 },
    ],
    t,
  );
  assert.equal(s.spentConvertedMinor, 22200);
  assert.equal(s.fxUsed.length, 2);
  assert.deepEqual(
    s.fxUsed.map((f) => [f.month, f.source]),
    [
      ["2026-09", "month"],
      ["2026-10", "month"],
    ],
  );
});

test("exponentes distintos y half-up", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-10", "100", "112500")]);
  const eurClp = must(pickFxRate(t, "EUR", "CLP", "2026-10"));
  assert.equal(convertMinor(BigInt(2), eurClp), BigInt(23));
  assert.equal(convertMinor(BigInt(1), eurClp), BigInt(11));
  const clpEur = must(pickFxRate(t, "CLP", "EUR", "2026-10"));
  assert.equal(convertMinor(BigInt(5624), clpEur), BigInt(500));
  assert.equal(convertMinor(BigInt(1), clpEur), BigInt(0));
});

test("respaldo por mes anterior en summarize", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-08", "100", "110000")]);
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(1000), count: 1 }],
    t,
  );
  assert.equal(s.fxUsed[0].source, "previous_month");
  assert.equal(
    formatFxUsed(s.fxUsed[0]),
    `EUR→CLP 1.100 · último mes con datos: ${formatFxMonth("2026-08")}`,
  );
  assert.equal(formatFxMonth("2026-10"), "oct 2026");
});

test("dedupe del mes anterior", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-08", "100", "110000")]);
  const s = summarizeBudgetSpend(
    "CLP",
    [
      { currency: "EUR", month: "2026-09", minor: BigInt(1000), count: 1 },
      { currency: "EUR", month: "2026-10", minor: BigInt(1000), count: 1 },
    ],
    t,
  );
  assert.equal(s.fxUsed.length, 1);
});

test("formatUnconvertedCount", () => {
  assert.equal(formatUnconvertedCount(0), null);
  assert.equal(formatUnconvertedCount(1), "1 gasto sin tasa");
  assert.equal(formatUnconvertedCount(3), "3 gastos sin tasa");
});

test("par sin datos usa el respaldo", () => {
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "USD", month: "2026-10", minor: BigInt(2000), count: 1 }],
    buildFxTable([]),
  );
  assert.equal(s.spentConvertedMinor, 19850);
  assert.deepEqual(s.fxUsed[0], {
    from: "USD",
    to: "CLP",
    rate: "992.480000",
    inverseRate: "0.001008",
    month: null,
    source: "fallback",
  });
  assert.equal(formatFxUsed(s.fxUsed[0]), "USD→CLP 992 · respaldo fijo del 13-11-2026");
});

test("tasa propia gana al respaldo", () => {
  const t = buildFxTable([row("EUR", "CLP", "2026-10", "100", "112000")]);
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(1000), count: 1 }],
    t,
  );
  assert.equal(s.fxUsed[0].source, "month");
  assert.equal(s.fxUsed[0].rate, "1120.000000");
});

test("par fuera de la tabla queda sin tasa", () => {
  const s = summarizeBudgetSpend(
    "CLP",
    [{ currency: "GBP", month: "2026-10", minor: BigInt(1000), count: 2 }],
    buildFxTable([]),
  );
  assert.equal(s.unconvertedCount, 2);
  assert.deepEqual(s.fxUsed, []);
  const s2 = summarizeBudgetSpend(
    "GBP",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(1000), count: 1 }],
    buildFxTable([]),
  );
  assert.equal(s2.unconvertedCount, 1);
  assert.equal(fallbackFxSums("GBP", "CLP"), null);
});

test("inversión del respaldo", () => {
  const s = summarizeBudgetSpend(
    "EUR",
    [{ currency: "CLP", month: "2026-10", minor: BigInt(109925), count: 1 }],
    buildFxTable([]),
  );
  assert.equal(s.spentConvertedMinor, 10000);
  assert.equal(formatFxUsed(s.fxUsed[0]), "EUR→CLP 1.099 · respaldo fijo del 13-11-2026");
});

test("cruce EUR/USD solo en el respaldo", () => {
  const usdBudget = summarizeBudgetSpend(
    "USD",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(10000), count: 1 }],
    buildFxTable([]),
  );
  assert.equal(usdBudget.spentConvertedMinor, 11076);
  assert.equal(
    formatFxUsed(usdBudget.fxUsed[0]),
    "EUR→USD 1,1076 · respaldo fijo del 13-11-2026",
  );
  const eurBudget = summarizeBudgetSpend(
    "EUR",
    [{ currency: "USD", month: "2026-10", minor: BigInt(10000), count: 1 }],
    buildFxTable([]),
  );
  assert.equal(eurBudget.spentConvertedMinor, 9029);
  const own = buildFxTable([
    row("EUR", "CLP", "2026-10", "100", "112000"),
    row("USD", "CLP", "2026-10", "100", "100000"),
  ]);
  const crossed = summarizeBudgetSpend(
    "USD",
    [{ currency: "EUR", month: "2026-10", minor: BigInt(10000), count: 1 }],
    own,
  );
  assert.equal(crossed.fxUsed[0].source, "fallback");
});

test("formatFallbackDate", () => {
  assert.equal(formatFallbackDate("2026-11-13"), "13-11-2026");
});
