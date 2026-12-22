import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SAN_NAV, SAN_NEVER_CLICK, SAN_ORIGIN, SAN_PROMO } from "./config.ts";
import {
  accountFromTransactions,
  accountingDateToIso,
  createApiLog,
  isAccountsUrl,
  isForbiddenClick,
  matchSanApi,
  topLevelKeys,
  amountToMinor,
  counterpartyOf,
  isIncompleteStop,
  splitRange,
  normalizeMovements,
  oldestDate,
  parseAccountHolder,
  parseGp,
  parseTransactionsPage,
  pathTemplate,
  pickSanBalance,
  scrubCapture,
  stableSanId,
  toExternalAccount,
} from "./parse.ts";
import type { ExternalMovement } from "../../core/provider.ts";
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
  const { movements, invalid } = normalizeMovements(rows("transactions-p1.json"), "EUR");
  assert.equal(invalid, 0);
  assert.equal(movements.length, 5);
  const [out, inn, shop, fee, refund] = movements;
  assert.equal(out.direction, "out");
  assert.equal(out.amountMinor, BigInt(180000));
  assert.equal(out.date, "2026-10-30");
  assert.ok(out.externalId.startsWith("san2:"));
  assert.equal(out.externalId, stableSanId(out.date, -BigInt(180000), out.description, 0));
  assert.equal(inn.direction, "in");
  assert.equal(shop.amountMinor, BigInt(2495));
  assert.equal(fee.amountMinor, BigInt(1));
  assert.equal(refund.direction, "in");
  assert.equal(refund.amountMinor, BigInt(6000));
  assert.ok(movements.every((m) => m.status === "posted"));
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
  assert.ok(a[0].externalId.startsWith("san2:"));
  const p1 = rows("transactions-p1.json");
  assert.equal(normalizeMovements([...p1, ...p1], "EUR").movements.length, 5);
});

test("normalizeMovements: id estable aunque cambien transactionId, hash y saldo entre sesiones", () => {
  const row = (transactionId: string, hash: string, balanceAfter: number): SanRow => ({
    transactionId,
    hash,
    accountingDate: "2026-10-01T00:00:00+02:00",
    description: "COMPRA CAFE LUNA",
    amount: -2.5,
    currency: "EUR",
    balanceAfter,
  });
  const a = normalizeMovements([row("a1", "ha1", 10), row("a2", "ha2", 7.5)], "EUR").movements;
  const b = normalizeMovements([row("b1", "hb1", 99), row("b2", "hb2", 96.5)], "EUR").movements;
  assert.equal(a.length, 2);
  assert.notEqual(a[0].externalId, a[1].externalId);
  assert.deepEqual(
    a.map((m) => m.externalId),
    b.map((m) => m.externalId),
  );
});

test("normalizeMovements: una copia repetida entre páginas (mismo transactionId) no suma índice", () => {
  const r1: SanRow = {
    transactionId: "p1",
    hash: null,
    accountingDate: "2026-10-01T00:00:00+02:00",
    description: "COMPRA CAFE LUNA",
    amount: -2.5,
    currency: "EUR",
    balanceAfter: 10,
  };
  const r2: SanRow = { ...r1, transactionId: "p2" };
  const r = normalizeMovements([r1, r1, r2], "EUR");
  assert.equal(r.movements.length, 2);
  assert.equal(r.duplicates, 1);
  const d = "COMPRA CAFE LUNA";
  assert.equal(r.movements[0].externalId, stableSanId("2026-10-01", -BigInt(250), d, 0));
  assert.equal(r.movements[1].externalId, stableSanId("2026-10-01", -BigInt(250), d, 1));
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
  assert.equal(splitRange(movements, { from: "2026-10-28", to: "2026-10-30" }).inRange.length, 3);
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

const API = `${SAN_ORIGIN}/oneweb/api`;

test("matchSanApi", () => {
  assert.deepEqual(matchSanApi(`${API}/v1/gp`), { kind: "gp" });
  assert.deepEqual(matchSanApi(`${API}/syst/v1/gp/`), { kind: "gp" });
  assert.deepEqual(matchSanApi(`${API}/syst/v1/gp`), { kind: "gp" });
  assert.equal(matchSanApi(`${API}/syst/v1/oneweb_gp/debts/timeline/gp`), null);
  assert.equal(matchSanApi(`${API}/v1/gpx`), null);
  assert.equal(matchSanApi(`https://evil.com/oneweb/api/v1/gp`), null);
  assert.deepEqual(matchSanApi(`${API}/v1/retail_accounts/${IBAN}`), { kind: "account" });
  assert.deepEqual(matchSanApi(`${API}/v1/retail_accounts/${IBAN}/transactions?_offset=abc`), {
    kind: "transactions",
    offset: "abc",
  });
  assert.deepEqual(matchSanApi(`${API}/v1/retail_accounts/${IBAN}/transactions`), {
    kind: "transactions",
    offset: null,
  });
  assert.deepEqual(matchSanApi(`${API}/syst/v1/retail_accounts/${IBAN}/transactions/`), {
    kind: "transactions",
    offset: null,
  });
  assert.equal(matchSanApi("nope"), null);
});

test("isAccountsUrl", () => {
  for (const p of ["/oneweb/accounts", "/oneweb/accounts/", "/oneweb/accounts/detail"]) {
    assert.equal(isAccountsUrl(`${SAN_ORIGIN}${p}`), true, p);
  }
  for (const p of ["/oneweb/accountsx", "/oneweb/global-position"]) {
    assert.equal(isAccountsUrl(`${SAN_ORIGIN}${p}`), false, p);
  }
  assert.equal(isAccountsUrl("https://evil.com/oneweb/accounts"), false);
  assert.equal(isAccountsUrl("nope"), false);
});

test("accountFromTransactions", () => {
  const page = parseTransactionsPage(fx("transactions-p1.json"));
  const acc = accountFromTransactions(page);
  assert.equal(acc?.ref, "santander-es:cc:4242");
  assert.equal(acc?.currency, "EUR");
  assert.equal(accountFromTransactions(null), null);
  assert.equal(accountFromTransactions({ iban: null, rows: [], next: null, scaRequired: false }), null);
  assert.equal(accountFromTransactions({ iban: "xx", rows: [], next: null, scaRequired: false }), null);
});

test("topLevelKeys", () => {
  assert.deepEqual(topLevelKeys({ a: 1, b: 2 }), ["a", "b"]);
  assert.deepEqual(topLevelKeys([1]), ["[array]"]);
  assert.deepEqual(topLevelKeys(null), []);
  assert.deepEqual(topLevelKeys({ a: 1, b: 2, c: 3 }, 2), ["a", "b"]);
});

test("createApiLog: dos tramos y descartadas", () => {
  const log = createApiLog({ before: 2, after: 3 });
  for (const e of ["a", "b", "c"]) log.push(e);
  log.markNav();
  for (const e of ["1", "2", "3", "4", "5"]) log.push(e);
  assert.deepEqual(log.snapshot(), { before: ["a", "b"], after: ["3", "4", "5"], dropped: 3 });
});

test("isForbiddenClick", () => {
  for (const n of ["Lo quiero", "Cerrar sesión", "Transferir"]) assert.equal(isForbiddenClick(n), true, n);
  for (const n of ["Cerrar", "Close"]) assert.equal(isForbiddenClick(n), false, n);
});

test("SAN_PROMO.closeName", () => {
  for (const n of ["Cerrar", "close", "Cerrar ventana"]) assert.ok(SAN_PROMO.closeName.test(n), n);
  for (const n of ["Cerrar sesión", "Lo quiero"]) assert.ok(!SAN_PROMO.closeName.test(n), n);
});

test("SAN_NAV.accountsOption", () => {
  for (const n of ["Cuentas", "Mis cuentas", "Ver todas las cuentas", "Cuenta corriente", "Cuentas, enlace de navegación", "Todas mis cuentas"]) {
    assert.ok(SAN_NAV.accountsOption.test(n), n);
  }
  for (const n of ["Certificados de cuenta", "Cuenta Nómina", "Abrir cuenta", "Contratar cuenta", "Hazte cliente", ...SAN_NEVER_CLICK]) {
    assert.ok(!SAN_NAV.accountsOption.test(n), n);
  }
});

test("SAN_NAV.productsGroup", () => {
  for (const n of ["1 Cuenta", "2 Cuentas", " 3 Cuentas "]) assert.ok(SAN_NAV.productsGroup.test(n), n);
  for (const n of ["1 Tarjeta", "Cuentas", "Tu dinero", "Produto"]) {
    assert.ok(!SAN_NAV.productsGroup.test(n), n);
  }
});

test("splitRange cuenta anteriores y posteriores (bordes incluidos)", () => {
  const m = (date: string) => ({ date }) as ExternalMovement;
  const r = splitRange(
    [m("2026-10-01"), m("2026-10-02"), m("2026-10-05"), m("2026-10-06")],
    { from: "2026-10-02", to: "2026-10-05" },
  );
  assert.equal(r.inRange.length, 2);
  assert.equal(r.before, 1);
  assert.equal(r.after, 1);
});

test("normalizeMovements cuenta duplicados entre páginas", () => {
  const p1 = rows("transactions-p1.json");
  const r = normalizeMovements([...p1, ...p1], "EUR");
  assert.equal(r.duplicates, p1.length);
});

test("isIncompleteStop", () => {
  for (const s of ["max_pages", "no_offset", "no_link", "page_timeout"] as const) {
    assert.equal(isIncompleteStop(s), true, s);
  }
  for (const s of ["reached_from", "no_more_pages"] as const) assert.equal(isIncompleteStop(s), false, s);
});

test("normalizeMovements: marca ownTransfer cuando la contraparte es el titular", () => {
  const row = (description: string): SanRow => ({
    transactionId: `t-${description.length}`,
    hash: null,
    accountingDate: "2026-10-01T00:00:00+02:00",
    description,
    amount: 100,
    currency: "EUR",
    balanceAfter: 10,
  });
  const own = row("TRANSFERENCIA INMEDIATA DE JUANA PEREZ SOTO, CONCEPTO AHORRO");
  const third = row("TRANSFERENCIA INMEDIATA DE JUAN EJEMPLO, CONCEPTO X");
  const [a, b] = normalizeMovements([own, third], "EUR", "Juana Pérez Soto").movements;
  assert.equal(a.ownTransfer, true);
  assert.equal(b.ownTransfer, undefined);
  assert.equal(normalizeMovements([own], "EUR").movements[0].ownTransfer, undefined);
  assert.equal(normalizeMovements([own], "EUR", null).movements[0].ownTransfer, undefined);
});

function balPage(rows: { date: string; bal: unknown; cur?: string }[], iban = IBAN) {
  return parseTransactionsPage({
    accountId: iban,
    transactionsDataList: rows.map((r) => ({
      transactionDetails: {
        accountingDate: `${r.date}T00:00:00+01:00`,
        amount: { amount: -1, currencyCode: r.cur ?? "EUR" },
        balanceResult: { amount: r.bal, currencyCode: "EUR" },
      },
    })),
  });
}
const mainBal = (amount: unknown, currencyCode = "EUR", accountId = IBAN) => ({
  accountId,
  mainBalance: { amount, currencyCode },
});

test("pickSanBalance: mainBalance de la ficha, sin asOf", () => {
  const r = pickSanBalance({ account: mainBal(1234.56), firstPage: null, iban: IBAN, currency: "EUR" });
  assert.deepEqual(r, { source: "account", report: { kind: "balance", balanceMinor: BigInt(123456) } });
});

test("pickSanBalance: saldo negativo se acepta", () => {
  const r = pickSanBalance({ account: mainBal(-50.25), firstPage: null, iban: IBAN, currency: "EUR" });
  assert.deepEqual(r?.report, { kind: "balance", balanceMinor: BigInt(-5025) });
});

test("pickSanBalance: ficha inválida cae al respaldo de transactions", () => {
  const firstPage = balPage([
    { date: "2026-10-30", bal: 77.7 },
    { date: "2026-10-29", bal: 10 },
  ]);
  for (const account of [mainBal(5, "EUR", "ES0000000000000000009999"), mainBal(5, "USD"), mainBal(1.234)]) {
    const r = pickSanBalance({ account, firstPage, iban: IBAN, currency: "EUR" });
    assert.equal(r?.source, "transactions");
    assert.equal(r?.asOf, "2026-10-30");
    assert.deepEqual(r?.report, { kind: "balance", balanceMinor: BigInt(7770) });
  }
});

test("pickSanBalance: respaldo exige fila más reciente primero, mismo IBAN y monto válido", () => {
  const ok = { account: null, iban: IBAN, currency: "EUR" };
  const unordered = balPage([
    { date: "2026-10-29", bal: 1 },
    { date: "2026-10-30", bal: 2 },
  ]);
  assert.equal(pickSanBalance({ ...ok, firstPage: unordered }), null);
  assert.equal(pickSanBalance({ ...ok, firstPage: balPage([{ date: "2026-10-30", bal: 1 }], "ES0000000000000000009999") }), null);
  assert.equal(pickSanBalance({ ...ok, firstPage: balPage([]) }), null);
  assert.equal(pickSanBalance({ ...ok, firstPage: balPage([{ date: "2026-10-30", bal: null }]) }), null);
  assert.equal(pickSanBalance({ ...ok, firstPage: balPage([{ date: "2026-10-30", bal: 1, cur: "USD" }]) }), null);
});

test("pickSanBalance: sin ficha ni página devuelve null", () => {
  assert.equal(pickSanBalance({ account: null, firstPage: null, iban: IBAN, currency: "EUR" }), null);
});
