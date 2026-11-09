import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  accountingDateToIso,
  amountToMinor,
  counterpartyOf,
  filterRange,
  normalizeMovements,
  oldestDate,
  parseAccountHolder,
  parseGp,
  parseTransactionsPage,
  pathTemplate,
  scrubCapture,
  toExternalAccount,
} from "./parse.ts";
import type { SanRow } from "./parse.ts";

const IBAN = "ES0000000000000000004242";
const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/santander-es/fixtures/${name}`, "utf8"));

test("amountToMinor sin float", () => {
  assert.equal(amountToMinor(-1800.00, "EUR"), BigInt(-180000));
  assert.equal(amountToMinor(24.95, "EUR"), BigInt(2495));
  assert.equal(amountToMinor(0.01, "EUR"), BigInt(1));
  assert.equal(amountToMinor(1700, "EUR"), BigInt(170000));
  assert.equal(amountToMinor(123456789.12, "EUR"), BigInt(12345678912));
  assert.equal(amountToMinor(0.1 + 0.2, "EUR"), null);
  assert.equal(amountToMinor(1e21, "EUR"), null);
  assert.equal(amountToMinor(NaN, "EUR"), null);
  assert.equal(amountToMinor("24.95", "EUR"), null);
  assert.equal(amountToMinor(24.95, "XXX"), null);
});

test("accountingDateToIso respeta la zona del string", () => {
  assert.equal(accountingDateToIso("2026-10-30T00:00:00+01:00"), "2026-10-30");
  assert.equal(accountingDateToIso("2026-03-29T00:00:00+02:00"), "2026-03-29");
  assert.equal(accountingDateToIso("2026-10-30"), "2026-10-30");
  assert.equal(accountingDateToIso("30/10/2026"), null);
  assert.equal(accountingDateToIso("2026-02-30T00:00:00+01:00"), null);
  assert.equal(accountingDateToIso(null), null);
});

test("parseGp", () => {
  const p = parseGp(fx("gp.json"));
  assert.ok(p);
  assert.equal(p.accounts.length, 1);
  assert.equal(p.accounts[0].ref, "santander-es:cc:4242");
  assert.equal(p.accounts[0].currency, "EUR");
  assert.equal(p.creditCount, 0);
  assert.deepEqual(toExternalAccount(p.accounts[0]), {
    ref: "santander-es:cc:4242",
    name: "Santander CUENTA COLECTIVOS ··4242",
    kind: "checking",
    currency: "EUR",
  });
  const withCredit = fx("gp.json") as { creditAccounts: { list: unknown[] } };
  withCredit.creditAccounts.list = [{}];
  assert.equal(parseGp(withCredit)?.creditCount, 1);
  assert.equal(parseGp({}), null);
});

test("parseAccountHolder", () => {
  assert.equal(parseAccountHolder(fx("account.json")), "Juana Pérez Soto");
  assert.equal(parseAccountHolder(null), null);
});

test("counterpartyOf", () => {
  assert.equal(
    counterpartyOf("TRANSFERENCIA INMEDIATA A FAVOR DE Juan Ejemplo CONCEPTO alquiler"),
    "JUAN EJEMPLO",
  );
  assert.equal(
    counterpartyOf("TRANSFERENCIA INMEDIATA DE WISE EUROPE SA, CONCEPTO X"),
    "WISE EUROPE SA",
  );
  assert.equal(counterpartyOf("RECIBO ORANGE ESPAGNE S.A."), null);
});

function rows(name: string): SanRow[] {
  const p = parseTransactionsPage(fx(name));
  assert.ok(p);
  return p.rows;
}

test("parseTransactionsPage", () => {
  const p = parseTransactionsPage(fx("transactions-p1.json"));
  assert.ok(p);
  assert.equal(p.rows.length, 5);
  assert.equal(p.iban, IBAN);
  assert.ok(p.next?.includes("_offset=abc123"));
  assert.equal(p.scaRequired, false);
  assert.equal(parseTransactionsPage(fx("transactions-p2.json"))?.next, null);
  const sca = { ...(fx("transactions-p1.json") as object), scaInfo: {} };
  assert.equal(parseTransactionsPage(sca)?.scaRequired, true);
  assert.equal(parseTransactionsPage({ transactionsDataList: null }), null);
});

test("normalizeMovements", () => {
  const { movements, invalid, pii } = normalizeMovements(rows("transactions-p1.json"), "EUR");
  assert.equal(invalid, 0);
  assert.equal(movements.length, 5);
  const [out, inn, shop, fee, refund] = movements;
  assert.equal(out.direction, "out");
  assert.equal(out.amountMinor, BigInt(180000));
  assert.equal(out.date, "2026-10-30");
  assert.equal(out.externalId, "01".repeat(25));
  assert.equal(inn.direction, "in");
  assert.equal(shop.amountMinor, BigInt(2495));
  assert.equal(fee.amountMinor, BigInt(1));
  assert.equal(refund.direction, "in");
  assert.equal(refund.amountMinor, BigInt(6000));
  assert.ok(movements.every((m) => m.status === "posted"));
  assert.ok(pii.includes("JUAN EJEMPLO"));
  assert.ok(!pii.some((n) => n.includes("WISE")));
});

test("normalizeMovements: id de respaldo estable y por índice; dedup entre páginas", () => {
  const base: SanRow = {
    transactionId: null,
    hash: null,
    accountingDate: "2026-10-01T00:00:00+02:00",
    description: "CAFE",
    amount: -2.5,
    currency: "EUR",
    balanceAfter: 10,
  };
  const a = normalizeMovements([base, base], "EUR").movements;
  const b = normalizeMovements([base, base], "EUR").movements;
  assert.equal(a.length, 2);
  assert.notEqual(a[0].externalId, a[1].externalId);
  assert.deepEqual(
    a.map((m) => m.externalId),
    b.map((m) => m.externalId),
  );
  assert.ok(a[0].externalId.startsWith("san:"));
  const p1 = rows("transactions-p1.json");
  assert.equal(normalizeMovements([...p1, ...p1], "EUR").movements.length, 5);
});

test("normalizeMovements descarta inválidos", () => {
  const bad: SanRow[] = [
    { ...rows("transactions-p1.json")[0], currency: "USD" },
    { ...rows("transactions-p1.json")[1], amount: 0 },
    { ...rows("transactions-p1.json")[2], accountingDate: "x" },
  ];
  const r = normalizeMovements(bad, "EUR");
  assert.equal(r.movements.length, 0);
  assert.equal(r.invalid, 3);
});

test("filterRange y oldestDate", () => {
  const { movements } = normalizeMovements(rows("transactions-p1.json"), "EUR");
  assert.equal(filterRange(movements, { from: "2026-10-28", to: "2026-10-30" }).length, 3);
  assert.equal(oldestDate(rows("transactions-p1.json")), "2026-10-26");
  assert.equal(oldestDate([]), null);
});

test("scrubCapture quita IBAN y titular", () => {
  const s = JSON.stringify([
    scrubCapture(fx("account.json"), IBAN),
    scrubCapture(fx("transactions-p1.json"), IBAN),
    scrubCapture(fx("gp.json"), IBAN),
  ]);
  assert.ok(!s.includes(IBAN));
  assert.ok(!s.includes("Juana"));
  assert.ok(s.includes("****4242"));
});

test("pathTemplate oculta el IBAN y la query", () => {
  assert.equal(
    pathTemplate(`https://particulares.bancosantander.es/oneweb/api/v1/retail_accounts/${IBAN}/transactions?_offset=abc`),
    "/oneweb/api/v1/retail_accounts/{IBAN}/transactions",
  );
});
