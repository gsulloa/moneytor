import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { hasTransferHint } from "../../core/text.ts";
import {
  accountRef,
  decimalToMinor,
  minorToDecimal,
  normalizeStatement,
  parseBalances,
  parseProfileType,
  parseProfiles,
  parseStatement,
  pickProfile,
  scrubForCapture,
  statementWindows,
  wiseAccounts,
  wiseDate,
} from "./parse.ts";

const RANGE = { from: "2026-10-01", to: "2026-10-31" };
const NOW = new Date("2026-11-07T12:00:00.000Z");
const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/wise/fixtures/${name}`, "utf8"));
const norm = (name: string, cur: string) =>
  normalizeStatement(parseStatement(fx(name)).transactions, cur, RANGE);
const big = (n: number) => BigInt(n);

test("decimalToMinor convierte sin floats", () => {
  assert.equal(decimalToMinor(104000, "CLP"), big(104000));
  assert.equal(decimalToMinor(-7.76, "EUR"), big(-776));
  assert.equal(decimalToMinor(8.69, "EUR"), big(869));
  assert.equal(decimalToMinor(10.5, "USD"), big(1050));
  assert.equal(decimalToMinor(3, "EUR"), big(300));
  assert.equal(decimalToMinor(1500, "JPY"), big(1500));
  assert.equal(decimalToMinor("10.50", "USD"), big(1050));
  assert.equal(decimalToMinor(0.01, "USD"), big(1));
  assert.equal(decimalToMinor(0, "EUR"), big(0));
  assert.equal(decimalToMinor(1234.56, "EUR"), big(123456));
  assert.equal(decimalToMinor("1.230", "EUR"), big(123));
  for (const [v, c] of [
    [10.5, "CLP"],
    [1.234, "EUR"],
    [1e-7, "EUR"],
    ["abc", "EUR"],
    [Infinity, "EUR"],
  ] as const) {
    assert.throws(() => decimalToMinor(v, c), BankSyncError);
  }
});

test("minorToDecimal", () => {
  assert.equal(minorToDecimal(big(776), "EUR"), "7.76");
  assert.equal(minorToDecimal(big(680), "GBP"), "6.80");
  assert.equal(minorToDecimal(big(104000), "CLP"), "104000");
  assert.equal(minorToDecimal(big(-5), "EUR"), "0.05");
  assert.equal(minorToDecimal(big(1500), "JPY"), "1500");
});

test("wiseDate usa la fecha local de Madrid", () => {
  assert.equal(wiseDate("2026-09-30T22:30:00.000Z"), "2026-10-01");
  assert.equal(wiseDate("2026-10-31T23:30:00.000Z"), "2026-11-01");
  assert.equal(wiseDate("2026-10-10T08:47:05.832Z"), "2026-10-10");
  assert.throws(() => wiseDate("x"), BankSyncError);
});

test("statementWindows", () => {
  assert.deepEqual(statementWindows(RANGE, NOW), [
    { intervalStart: "2026-09-30T00:00:00.000Z", intervalEnd: "2026-11-01T23:59:59.999Z" },
  ]);
  const w = statementWindows({ from: "2026-11-01", to: "2026-11-07" }, NOW);
  assert.equal(w[w.length - 1].intervalEnd, "2026-11-07T12:00:00.000Z");
  const parts = statementWindows(RANGE, NOW, 10);
  assert.equal(parts.length, 4);
  assert.equal(parts[0].intervalStart, "2026-09-30T00:00:00.000Z");
  assert.equal(parts[3].intervalEnd, "2026-11-01T23:59:59.999Z");
  for (let i = 1; i < parts.length; i++) {
    assert.equal(
      Date.parse(parts[i].intervalStart),
      Date.parse(parts[i - 1].intervalEnd) + 1,
    );
  }
});

test("parseProfileType", () => {
  assert.equal(parseProfileType(undefined), "personal");
  assert.equal(parseProfileType(""), "personal");
  assert.equal(parseProfileType("Personal"), "personal");
  assert.equal(parseProfileType("BUSINESS"), "business");
  assert.throws(
    () => parseProfileType("otro"),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
});

test("perfiles", () => {
  const profiles = parseProfiles(fx("profiles.json"));
  assert.equal(profiles.length, 2);
  assert.deepEqual(pickProfile(profiles, "personal"), {
    id: 14575282,
    type: "personal",
    holderNames: ["Oliver Wilson"],
  });
  assert.deepEqual(pickProfile(profiles, "business"), {
    id: 14575290,
    type: "business",
    holderNames: [],
  });
  const isConfig = (e: unknown) => e instanceof BankSyncError && e.code === "config";
  assert.throws(() => pickProfile([], "personal"), isConfig);
  const biz = { id: 1, type: "business" as const, holderNames: [] };
  assert.throws(() => pickProfile([biz, { ...biz, id: 2 }], "business"), isConfig);
});

test("wiseAccounts", () => {
  const profiles = parseProfiles(fx("profiles.json"));
  const balances = parseBalances(fx("balances.json"));
  const { accounts, balanceByRef } = wiseAccounts(pickProfile(profiles, "personal"), balances);
  assert.deepEqual(
    accounts.map((a) => a.ref),
    ["wise:51d5f475:CLP", "wise:51d5f475:EUR", "wise:51d5f475:JPY", "wise:51d5f475:USD"],
  );
  assert.ok(accounts.every((a) => a.kind === "wallet"));
  assert.equal(accounts[0].name, "Wise CLP");
  assert.equal(balanceByRef.get("wise:51d5f475:EUR")?.id, 200001);
  const biz = wiseAccounts(pickProfile(profiles, "business"), balances);
  assert.ok(biz.accounts[0].name.endsWith(" (empresa)"));
});

test("accountRef usa una clave corta sin números largos", () => {
  assert.equal(accountRef(123456789, "EUR"), "wise:f7c3bc1d:EUR");
  assert.ok(!/\d{9,}/.test(accountRef(123456789, "EUR")));
});

type Row = [string, string, number, string, string];
const rows = (ms: ReturnType<typeof norm>): Row[] =>
  ms.map((m) => [m.externalId, m.date, Number(m.amountMinor), m.direction, m.description]);

test("normalizeStatement EUR", () => {
  assert.deepEqual(rows(norm("statement-eur.json", "EUR")), [
    ["CARD-249281", "2026-10-10", 776, "out", "TFL.GOV.UK/CP - 6.80 GBP A TIPO 1.14 - INCLUYE COMISION 0.04 EUR"],
    ["BALANCE-1234567", "2026-10-12", 10052, "out", "CONVERSION WISE 100.52 EUR A 104000 CLP - TIPO 1040 - INCLUYE COMISION 0.52 EUR"],
    ["CARD-249281:REFUND:2026-10-14T09:00:00.000Z", "2026-10-14", 776, "in", "DEVOLUCION TFL.GOV.UK/CP"],
    ["TRANSFER-555001", "2026-10-20", 5045, "out", "TRANSFERENCIA - SENT MONEY TO JOHN SMITH - INCLUYE COMISION 0.45 EUR"],
    ["CARD-249100", "2026-10-01", 250, "out", "CAFE CENTRAL"],
  ]);
});

test("normalizeStatement CLP, USD y JPY", () => {
  const clp = norm("statement-clp.json", "CLP");
  assert.deepEqual(rows(clp), [
    ["BALANCE-1234567", "2026-10-12", 104000, "in", "CONVERSION WISE 100.52 EUR A 104000 CLP - TIPO 1040"],
    ["DEPOSIT-777001", "2026-10-05", 100000, "in", "CARGA DE SALDO DESDE OLIVER WILSON - REF CARGA"],
    ["CARD-249300", "2026-10-18", 15990, "out", "UNIMARC"],
  ]);
  assert.deepEqual(clp[1].counterparty, { name: "OLIVER WILSON" });
  assert.ok(
    !JSON.stringify(clp[1], (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes("7890"),
  );
  assert.deepEqual(rows(norm("statement-usd.json", "USD")), [
    ["CARD-249310", "2026-10-22", 1050, "out", "AMAZON.COM"],
    ["INTEREST-1001", "2026-10-31", 1, "in", "INTEREST EARNED"],
  ]);
  assert.deepEqual(rows(norm("statement-jpy.json", "JPY")), [
    ["CARD-249320", "2026-10-25", 1500, "out", "LAWSON"],
  ]);
});

test("counterparty en tarjeta", () => {
  assert.deepEqual(norm("statement-eur.json", "EUR")[0].counterparty, { name: "Tfl.gov.uk/cp" });
});

test("conversión: misma referencia en ambas patas", () => {
  const e2 = norm("statement-eur.json", "EUR")[1];
  const c1 = norm("statement-clp.json", "CLP")[0];
  assert.equal(e2.externalId, "BALANCE-1234567");
  assert.equal(c1.externalId, "BALANCE-1234567");
  assert.equal(e2.direction, "out");
  assert.equal(c1.direction, "in");
  assert.equal(e2.amountMinor, big(10052));
  assert.equal(c1.amountMinor, big(104000));
});

test("comisión incluida en el monto y en la glosa", () => {
  const eur = norm("statement-eur.json", "EUR");
  assert.ok(eur[1].description.includes("INCLUYE COMISION"));
  assert.ok(eur[3].description.includes("INCLUYE COMISION"));
  assert.equal(eur[3].amountMinor, big(5045));
});

test("tarjeta con conversión automática no parece transferencia", () => {
  const eur = norm("statement-eur.json", "EUR");
  assert.ok(eur[0].description.includes("6.80 GBP A TIPO 1.14"));
  assert.ok(!eur[0].description.includes("PAGO TARJETA"));
  assert.equal(hasTransferHint(eur[0].description), false);
  assert.equal(hasTransferHint(eur[1].description), true);
  assert.equal(hasTransferHint(norm("statement-clp.json", "CLP")[1].description), true);
});

test("reembolso: id propio y estable", () => {
  const a = norm("statement-eur.json", "EUR");
  const b = norm("statement-eur.json", "EUR");
  assert.notEqual(a[2].externalId, a[0].externalId);
  assert.equal(a[2].externalId, b[2].externalId);
});

test("otra moneda dentro del extracto lanza provider", () => {
  const st = parseStatement(fx("statement-eur.json"));
  assert.throws(
    () => normalizeStatement(st.transactions, "CLP", RANGE),
    (e) => e instanceof BankSyncError && e.code === "provider",
  );
});

test("scrubForCapture quita PII sin mutar la entrada", () => {
  const profiles = fx("profiles.json");
  const before = JSON.stringify(profiles);
  const out = JSON.stringify(scrubForCapture(profiles));
  for (const k of ["address", "dateOfBirth", "contactDetails"]) {
    assert.ok(!out.includes(`"${k}"`), k);
  }
  assert.equal(JSON.stringify(profiles), before);
  assert.ok(!JSON.stringify(scrubForCapture(fx("statement-clp.json"))).includes("senderAccount"));
});
