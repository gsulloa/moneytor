import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLE_ROWS, santanderSheet } from "./santander-es.fixture.ts";
import type { FixtureRow } from "./santander-es.fixture.ts";
import { santanderEs } from "./santander-es.ts";

function okParse(sheet = santanderSheet(SAMPLE_ROWS)) {
  const r = santanderEs.parse(sheet);
  assert.ok(r.ok, r.ok ? "" : r.errors.join(" "));
  return r;
}

test("detect reconoce la hoja sintética", () => {
  assert.deepEqual(santanderEs.detect(santanderSheet(SAMPLE_ROWS)), {
    ibanLast4: "4242",
    alias: "CUENTA COLECTIVOS",
    currency: "EUR",
    headerRow: 5,
    firstCol: 0,
  });
});

test("detect: sin nombre de hoja, con otra posición de columnas", () => {
  assert.ok(santanderEs.detect(santanderSheet(SAMPLE_ROWS, { name: null })));
  assert.ok(santanderEs.detect(santanderSheet(SAMPLE_ROWS, { colOffset: 0 })));
  const d = santanderEs.detect(santanderSheet(SAMPLE_ROWS, { colOffset: 4 }));
  assert.ok(d);
  assert.equal(d.firstCol, 2);
});

test("detect rechaza otras hojas", () => {
  assert.equal(santanderEs.detect(santanderSheet(SAMPLE_ROWS, { name: "Hoja1" })), null);
  assert.equal(
    santanderEs.detect(santanderSheet(SAMPLE_ROWS, { iban: "no es una iban" })),
    null,
  );
  assert.equal(
    santanderEs.detect({ name: null, rows: [["Fecha", "Tipo", "Cuenta", "Monto"]] }),
    null,
  );
});

test("parse: fechas, montos, saldos y filas", () => {
  const r = okParse();
  assert.deepEqual(r.account, { ibanLast4: "4242", currency: "EUR", alias: "CUENTA COLECTIVOS" });
  const [a, b] = r.movements;
  assert.equal(a.date, "2026-11-03");
  assert.equal(a.amountMinor, 180000);
  assert.equal(a.direction, "out");
  assert.equal(a.balanceMinor, 120034);
  assert.equal(a.description, "DOMICILIACION IMPUESTO IRPF");
  assert.equal(a.line, 7);
  assert.equal(b.amountMinor, 2495);
  assert.equal(b.direction, "in");
  assert.equal(r.movements.length, SAMPLE_ROWS.length);
});

test("externalId: estable, con formato y robusto a solapes", () => {
  const a = okParse();
  const b = okParse();
  assert.deepEqual(
    a.movements.map((m) => m.externalId),
    b.movements.map((m) => m.externalId),
  );
  for (const m of a.movements) assert.match(m.externalId, /^ses:[0-9a-f]{32}$/);

  const subset: FixtureRow[] = [
    { op: "09/11/2026", concepto: "Compra Nueva", importe: -1.5, saldo: 10 },
    SAMPLE_ROWS[2],
    SAMPLE_ROWS[0],
  ];
  const c = okParse(santanderSheet(subset));
  assert.equal(c.movements[1].externalId, a.movements[2].externalId);
  assert.equal(c.movements[2].externalId, a.movements[0].externalId);
});

test("filas idénticas dan ids distintos y el primero coincide con el de una sola", () => {
  const a = okParse();
  const twinA = a.movements[5];
  const twinB = a.movements[6];
  assert.notEqual(twinA.externalId, twinB.externalId);
  const single = okParse(santanderSheet([SAMPLE_ROWS[5]]));
  assert.equal(single.movements[0].externalId, twinA.externalId);
});

function errorsOf(rows: FixtureRow[], opts?: Parameters<typeof santanderSheet>[1]): string[] {
  const r = santanderEs.parse(santanderSheet(rows, opts));
  assert.ok(!r.ok);
  return r.errors;
}

test("parse: errores que nombran la fila", () => {
  const base = { concepto: "X", saldo: 1 };
  assert.match(errorsOf([{ ...base, op: "31/02/2026", importe: 1 }])[0], /^Fila 7: fecha/);
  assert.match(errorsOf([{ ...base, op: "01/02/2026", importe: "24,95" }])[0], /^Fila 7: /);
  assert.match(errorsOf([{ ...base, op: "01/02/2026", importe: 1.005 }])[0], /decimales/);
  assert.match(errorsOf([{ ...base, op: "01/02/2026", importe: 0 }])[0], /en cero/);
});

test("parse: más de 5 errores se resumen", () => {
  const rows: FixtureRow[] = Array.from({ length: 8 }, () => ({
    op: "99/99/2026",
    concepto: "X",
    importe: 1,
    saldo: 1,
  }));
  const errors = errorsOf(rows);
  assert.equal(errors.length, 6);
  assert.equal(errors[5], "…y 3 errores más.");
});

test("parse: monedas", () => {
  assert.match(errorsOf(SAMPLE_ROWS, { currencyHeader: "IMPORTE XYZ" })[0], /Moneda no soportada/);
  const usd = okParse(santanderSheet(SAMPLE_ROWS, { currencyHeader: "IMPORTE USD" }));
  assert.equal(usd.account.currency, "USD");
});

test("parse: máximo de movimientos y hoja vacía", () => {
  const many: FixtureRow[] = Array.from({ length: 1001 }, (_, i) => ({
    op: "01/11/2026",
    concepto: `Mov ${i}`,
    importe: -1,
    saldo: 1,
  }));
  assert.match(errorsOf(many)[0], /el máximo es 1\.000/);
  assert.match(errorsOf([])[0], /no tiene movimientos/);
});

test("privacidad: no expone la IBAN completa ni el titular", () => {
  const sheet = santanderSheet(SAMPLE_ROWS);
  const out = JSON.stringify([santanderEs.detect(sheet), santanderEs.parse(sheet)]);
  assert.ok(!out.includes("ES0000000000000000004242"));
  assert.ok(!out.includes("ES00 0000"));
  assert.ok(!out.includes("TITULAR DE PRUEBA"));
});

test("externalRef y accountName", () => {
  assert.equal(santanderEs.externalRef("4242"), "santander-es:cc:4242");
  assert.equal(
    santanderEs.accountName({ alias: "CUENTA COLECTIVOS", ibanLast4: "4242" }),
    "Santander CUENTA COLECTIVOS ··4242",
  );
});
