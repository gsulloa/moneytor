import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { fakeAccounts, fakeBalances, fakeMovementsFor, parseFakeFile } from "./parse.ts";

const RANGE = { from: "2026-10-01", to: "2026-11-05" };
const file = (movements: unknown[]) =>
  JSON.stringify({
    accounts: [{ ref: "r", name: "N", kind: "checking", currency: "CLP", movements }],
  });

test("daysAgo es relativo a range.to y se filtra fuera de rango", () => {
  const f = parseFakeFile(
    file([
      { id: "a", daysAgo: 0, amount: "100", direction: "out", description: "café  bar" },
      { id: "b", daysAgo: 100, amount: 5, direction: "in", description: "x" },
      { id: "c", date: "2026-10-10", amount: "7", direction: "in", description: "y" },
    ]),
  );
  const ms = fakeMovementsFor(f, "r", RANGE);
  assert.deepEqual(
    ms.map((m) => [m.externalId, m.date]),
    [
      ["a", "2026-11-05"],
      ["c", "2026-10-10"],
    ],
  );
  assert.equal(ms[0].amountMinor, BigInt(100));
  assert.equal(ms[0].status, "posted");
  assert.equal(ms[0].description, "CAFE BAR");
  assert.deepEqual(fakeMovementsFor(f, "otra", RANGE), []);
});

test("date y daysAgo juntos es un error", () => {
  assert.throws(
    () =>
      parseFakeFile(
        file([{ id: "a", date: "2026-10-10", daysAgo: 1, amount: "1", direction: "in", description: "" }]),
      ),
    BankSyncError,
  );
});

test("las fixtures D9 (corrida 1 y 2) parsean con 2 movimientos cada una", () => {
  for (const name of ["fake-d9-run1.json", "fake-d9-run2.json"]) {
    const f = parseFakeFile(readFileSync(`scripts/bank-sync/fixtures/${name}`, "utf8"));
    assert.equal(
      f.accounts.reduce((n, a) => n + a.movements.length, 0),
      2,
      name,
    );
  }
});

test("la fixture canónica tiene 3 cuentas y 12 movimientos", () => {
  const f = parseFakeFile(readFileSync("scripts/bank-sync/fixtures/fake.json", "utf8"));
  assert.equal(fakeAccounts(f).length, 3);
  assert.equal(f.accounts.reduce((n, a) => n + a.movements.length, 0), 12);
});

test("fakeBalances convierte el balance opcional de cada cuenta", () => {
  const f = parseFakeFile(
    JSON.stringify({
      accounts: [
        { ref: "a", name: "A", kind: "checking", currency: "CLP", balance: { kind: "balance", amount: "-500" }, movements: [] },
        { ref: "b", name: "B", kind: "credit_card", currency: "CLP", balance: { kind: "card", used: "1000", limit: "5000" }, movements: [] },
        { ref: "c", name: "C", kind: "checking", currency: "CLP", movements: [] },
      ],
    }),
  );
  assert.deepEqual(fakeBalances(f), [
    { ref: "a", report: { kind: "balance", balanceMinor: BigInt(-500) } },
    {
      ref: "b",
      report: { kind: "card", usedMinor: BigInt(1000), availableMinor: null, limitMinor: BigInt(5000) },
    },
  ]);
  assert.deepEqual(fakeBalances(parseFakeFile(file([]))), []);
});
