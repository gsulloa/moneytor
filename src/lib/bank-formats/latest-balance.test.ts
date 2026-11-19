import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptFileBalance, latestFileBalance } from "./latest-balance.ts";
import type { BankFormatMovement } from "./types.ts";
import { SAMPLE_ROWS, santanderSheet } from "./santander-es.fixture.ts";
import { santanderEs } from "./santander-es.ts";

function mv(date: string, signed: number, balance: number | null): BankFormatMovement {
  return {
    line: 1,
    date,
    amountMinor: Math.abs(signed),
    direction: signed >= 0 ? "in" : "out",
    description: "x",
    balanceMinor: balance,
    externalId: "ses:" + "0".repeat(32),
  };
}

test("ascendente: última fila del último día", () => {
  const r = latestFileBalance([
    mv("2026-11-01", 100, 1100),
    mv("2026-11-02", -50, 1050),
    mv("2026-11-02", 10, 1060),
  ]);
  assert.deepEqual(r, { asOf: "2026-11-02", balanceMinor: 1060 });
});

test("descendente: primera fila del último día", () => {
  const r = latestFileBalance([
    mv("2026-11-02", 10, 1060),
    mv("2026-11-02", -50, 1050),
    mv("2026-11-01", 100, 1100),
  ]);
  assert.deepEqual(r, { asOf: "2026-11-02", balanceMinor: 1060 });
});

test("un solo día: cadena ascendente", () => {
  const r = latestFileBalance([mv("2026-11-02", 100, 1100), mv("2026-11-02", -50, 1050)]);
  assert.deepEqual(r, { asOf: "2026-11-02", balanceMinor: 1050 });
});

test("un solo día: cadena descendente", () => {
  const r = latestFileBalance([mv("2026-11-02", -50, 1050), mv("2026-11-02", 100, 1100)]);
  assert.deepEqual(r, { asOf: "2026-11-02", balanceMinor: 1050 });
});

test("un solo día sin cadena: null", () => {
  assert.equal(latestFileBalance([mv("2026-11-02", 100, 1), mv("2026-11-02", -50, 7)]), null);
});

test("ignora filas sin saldo; todas sin saldo: null", () => {
  const r = latestFileBalance([mv("2026-11-01", 100, 1100), mv("2026-11-03", -50, null)]);
  assert.deepEqual(r, { asOf: "2026-11-01", balanceMinor: 1100 });
  assert.equal(latestFileBalance([mv("2026-11-01", 100, null)]), null);
  assert.equal(latestFileBalance([]), null);
});

test("fixture sintético de Santander", () => {
  const p = santanderEs.parse(santanderSheet(SAMPLE_ROWS));
  assert.ok(p.ok);
  assert.deepEqual(latestFileBalance(p.movements), { asOf: "2026-11-08", balanceMinor: 255280 });
});

test("acceptFileBalance: rechaza fecha futura y acepta hoy o pasado", () => {
  const b = { asOf: "2026-11-20", balanceMinor: 100 };
  assert.deepEqual(acceptFileBalance(b, "2026-11-19"), { balance: null, rejected: true });
  assert.deepEqual(acceptFileBalance(b, "2026-11-20"), { balance: b, rejected: false });
  assert.deepEqual(acceptFileBalance(null, "2026-11-19"), { balance: null, rejected: false });
});
