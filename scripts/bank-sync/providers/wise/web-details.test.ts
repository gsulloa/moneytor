import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  addDetailResponse,
  classifyDetailUrl,
  decimalToMinorRounded,
  detailIdMatches,
  emptyDetailBundle,
  extractDepositBalanceId,
  extractFunding,
  extractPaidAndFee,
  extractRecipient,
  hasDetailData,
  extractTransferAmounts,
  extractHolderNames,
  fundingFromValue,
  holderNameMatches,
  isProfileUrl,
  recipientOwnership,
  toMoney,
} from "./web-details.ts";
import type { DetailBundle } from "./web-details.ts";

const bridge = (): DetailBundle =>
  JSON.parse(
    readFileSync("scripts/bank-sync/providers/wise/fixtures/web/detail-bridge.json", "utf8"),
  ) as DetailBundle;
const bundle = (over: Partial<DetailBundle>): DetailBundle => ({ ...emptyDetailBundle(), ...over });

test("classifyDetailUrl", () => {
  const base = "https://wise.com/gateway";
  assert.deepEqual(classifyDetailUrl(`${base}/v1/profiles/123/activities/QUJD/details`), {
    kind: "activityDetails",
    id: "QUJD",
  });
  assert.deepEqual(classifyDetailUrl(`${base}/v3/profiles/123/transfers/7000001`), {
    kind: "transfer",
    id: "7000001",
  });
  assert.equal(
    classifyDetailUrl(`${base}/v3/profiles/123/quotes/11111111-2222-3333-4444-555555555555`)?.kind,
    "quote",
  );
  assert.deepEqual(classifyDetailUrl(`${base}/v2/accounts/8000001`), {
    kind: "account",
    id: "8000001",
  });
  assert.equal(classifyDetailUrl(`${base}/v1/transfers/1/money-tracker`), null);
  assert.equal(classifyDetailUrl("https://otro.com/gateway/v2/accounts/1"), null);
  assert.equal(classifyDetailUrl("x"), null);
});

test("addDetailResponse", () => {
  const b = emptyDetailBundle();
  addDetailResponse(b, { kind: "transfer", id: "1" }, { a: 1 }, "2");
  assert.equal(b.transfer, null);
  addDetailResponse(b, { kind: "transfer", id: "2" }, { a: 2 }, "2");
  assert.deepEqual(b.transfer, { a: 2 });
  addDetailResponse(b, { kind: "activityDetails", id: "x" }, { first: true }, "2");
  addDetailResponse(b, { kind: "activityDetails", id: "y" }, { first: false }, "2");
  assert.deepEqual(b.activityDetails, { first: true });
  addDetailResponse(b, { kind: "quote", id: "q" }, 1, "2");
  addDetailResponse(b, { kind: "quote", id: "q" }, 2, "2");
  addDetailResponse(b, { kind: "account", id: "1" }, 3, "2");
  assert.deepEqual(b.quotes, [1, 2]);
  assert.deepEqual(b.accounts, [3]);
});

test("detail-bridge: montos, financiamiento y destinatario", () => {
  const b = bridge();
  assert.deepEqual(extractTransferAmounts(b), {
    source: { minor: BigInt(1200000), currency: "CLP" },
    target: { minor: BigInt(100000), currency: "EUR" },
  });
  assert.deepEqual(extractFunding(b), { explicit: "external", preferred: "external" });
  const r = extractRecipient(b);
  assert.ok(r);
  assert.equal(r.last4, "4242");
  assert.equal(r.currency, "EUR");
  assert.equal(r.bankName, "BANCO SANTANDER S.A.");
  assert.equal(r.ownedByCustomer, true);
  assert.equal(r.holderName, "Titular Ficticio");
  for (const v of [
    "Titular Ficticio",
    "ES9121000418450200054242",
    "BSCHESMMXXX",
    "titular@example.invalid",
    "ES91 2100 0418 4502 0005 4242",
  ]) {
    assert.ok(r.pii.includes(v), v);
  }
});

test("tolerancia de la extracción", () => {
  // payIn dentro de un objeto hijo directo
  assert.equal(
    extractFunding(bundle({ quotes: [{ paymentOption: { payIn: "BALANCE" } }] })).explicit,
    "balance",
  );
  // solo paymentOptions[]: lista opciones, no la elegida
  assert.equal(
    extractFunding(bundle({ quotes: [{ paymentOptions: [{ payIn: "BALANCE" }] }] })).explicit,
    null,
  );
  assert.equal(
    extractFunding(bundle({ transfer: { payInMethod: { type: "BANK_TRANSFER" } } })).explicit,
    "external",
  );
  // cuenta con solo displayFields
  const onlyFields = bundle({
    accounts: [{ id: 1, currency: "EUR", displayFields: [{ key: "iban", label: "IBAN", value: "ES91 2100 0418 4502 0005 4242" }] }],
  });
  assert.equal(extractRecipient(onlyFields)?.last4, "4242");
  // cuenta con solo longAccountSummary
  const summary = bundle({
    accounts: [{ id: 1, currency: "EUR", longAccountSummary: "EUR account ending in 4242" }],
  });
  assert.equal(extractRecipient(summary)?.last4, "4242");
  // dos cuentas sin targetAccount
  assert.equal(
    extractRecipient(bundle({ accounts: [{ id: 1, accountSummary: "··1111" }, { id: 2, accountSummary: "··2222" }] })),
    null,
  );
  // targetAccount como string
  const two = bundle({
    transfer: { targetAccount: "8000001" },
    accounts: [
      { id: 1, accountSummary: "··1111" },
      { id: 8000001, accountSummary: "··4242" },
    ],
  });
  assert.equal(extractRecipient(two)?.last4, "4242");
  // montos como string y como objeto
  for (const src of ["1000.00", { value: 1000, currency: "EUR" }]) {
    const amounts = extractTransferAmounts(
      bundle({ transfer: { targetValue: src, targetCurrency: "EUR", sourceValue: 5, sourceCurrency: "EUR" } }),
    );
    assert.equal(amounts.target?.minor, BigInt(100000));
  }
  assert.deepEqual(toMoney("1000.001", "EUR"), { minor: BigInt(100000), currency: "EUR" });
});

test("fundingFromValue", () => {
  assert.equal(fundingFromValue("BALANCE"), "balance");
  assert.equal(fundingFromValue("BANK_TRANSFER"), "external");
  assert.equal(fundingFromValue("PISP"), "external");
  assert.equal(fundingFromValue("???"), null);
  assert.equal(fundingFromValue(42), null);
});

test("extractDepositBalanceId", () => {
  assert.equal(extractDepositBalanceId(bundle({ transfer: { targetBalanceId: 2002 } })), "2002");
  assert.equal(extractDepositBalanceId(emptyDetailBundle()), null);
});

test("recipientOwnership", () => {
  const rinfo = extractRecipient(bridge())!;
  assert.equal(recipientOwnership({ ...rinfo, ownedByCustomer: true }, []), "own");
  assert.equal(
    recipientOwnership({ ...rinfo, ownedByCustomer: false }, ["Titular Ficticio"]),
    "third_party",
  );
  const noFlag = { ...rinfo, ownedByCustomer: null };
  assert.equal(recipientOwnership(noFlag, ["TITULAR FICTICIO"]), "own");
  assert.equal(recipientOwnership(noFlag, ["Otra Persona"]), "third_party");
  assert.equal(recipientOwnership(noFlag, []), "unknown");
  assert.equal(
    recipientOwnership({ ...noFlag, holderName: null }, ["Titular Ficticio"]),
    "unknown",
  );
});

test("holderNameMatches", () => {
  assert.equal(holderNameMatches("Titular Ficticio", "TITULAR  FICTICIO"), true);
  assert.equal(holderNameMatches("Titular Ficticio", "Titular Andrés Ficticio Soto"), true);
  assert.equal(holderNameMatches("José Pérez", "Jose Perez"), true);
  assert.equal(holderNameMatches("Titular", "Titular Ficticio"), false);
  assert.equal(holderNameMatches("Juan Pérez", "Juan Soto"), false);
});

test("isProfileUrl y extractHolderNames", () => {
  assert.equal(isProfileUrl("https://wise.com/gateway/v2/profiles"), true);
  assert.equal(isProfileUrl("https://wise.com/gateway/v1/profiles/123/"), true);
  assert.equal(isProfileUrl("https://wise.com/gateway/v4/profiles/123/balances"), false);
  assert.equal(isProfileUrl("https://evil.com/gateway/v2/profiles"), false);
  assert.equal(isProfileUrl("no-url"), false);
  assert.deepEqual(
    extractHolderNames(
      [[{ id: 123, fullName: "Titular Ficticio" }, { id: 999, fullName: "Empresa X SpA" }]],
      "123",
    ),
    ["Titular Ficticio"],
  );
  assert.deepEqual(
    extractHolderNames([{ id: 123, details: { firstName: "Titular", lastName: "Ficticio" } }], "123"),
    ["Titular Ficticio"],
  );
  assert.deepEqual(extractHolderNames([null, 5, "x"], null), []);
});

// --- BS-11 (#54) ---

const combinedRaw = (): Record<string, unknown> =>
  JSON.parse(
    readFileSync("scripts/bank-sync/providers/wise/fixtures/web/detail-combined-bs11.json", "utf8"),
  ) as Record<string, unknown>;

test("decimalToMinorRounded", () => {
  const cases: [number | string, string, bigint][] = [
    [1200000, "CLP", BigInt(1200000)],
    ["1200000.4", "CLP", BigInt(1200000)],
    ["1200000.5", "CLP", BigInt(1200001)],
    [1800.00, "EUR", BigInt(180000)],
    ["1800.005", "EUR", BigInt(180001)],
    [0.1 + 0.2, "EUR", BigInt(30)],
    [1188000.0000000002, "CLP", BigInt(1188000)],
    ["12000.00", "CLP", BigInt(12000)],
    ["-12.345", "EUR", BigInt(-1235)],
  ];
  for (const [v, cur, want] of cases) assert.equal(decimalToMinorRounded(v, cur), want, `${v} ${cur}`);
  assert.throws(() => decimalToMinorRounded(1e21, "CLP"));
  assert.throws(() => decimalToMinorRounded("1,5", "CLP"));
  assert.throws(() => decimalToMinorRounded(NaN, "CLP"));
});

test("BS-11 respuesta combinada real: vía addDetailResponse y como bundle", () => {
  const b1 = emptyDetailBundle();
  addDetailResponse(b1, { kind: "activityDetails", id: "VFJBTlNGRVI6NzAwMDAwMQ==" }, combinedRaw(), "7000001");
  const b2 = combinedRaw() as unknown as DetailBundle;
  for (const b of [b1, b2]) {
    const amounts = extractTransferAmounts(b);
    assert.deepEqual(amounts.source, { minor: BigInt(1188000), currency: "CLP" });
    assert.deepEqual(amounts.target, { minor: BigInt(100000), currency: "EUR" });
    const pf = extractPaidAndFee(b);
    assert.deepEqual(pf.paid, { minor: BigInt(1200000), currency: "CLP" });
    assert.deepEqual(pf.fee, { minor: BigInt(12000), currency: "CLP" });
    assert.equal(extractFunding(b).explicit, "external");
    const r = extractRecipient(b);
    assert.equal(r?.last4, "4242");
    assert.equal(r?.currency, "EUR");
    assert.equal(r?.ownedByCustomer, true);
  }
  const inner = b1.activityDetails as { resource: { id: number } };
  assert.equal(inner.resource.id, 7000001);
  assert.equal((b1.transfer as { id: number }).id, 7000001);
});

test("BS-11 respaldos de monto pagado", () => {
  const t = { sourceAmount: 1188000, sourceCurrency: "CLP", feeAmount: 12000 };
  assert.deepEqual(extractPaidAndFee(bundle({ transfer: t })).paid, { minor: BigInt(1200000), currency: "CLP" });
  assert.equal(extractPaidAndFee(bundle({ transfer: { sourceAmount: 1188000, sourceCurrency: "CLP" } })).paid, null);
  assert.equal(extractPaidAndFee(bundle({ transfer: { ...t, feeAmount: 0 } })).fee, null);
});

test("BS-11 funding POST y propiedad por quote", () => {
  assert.equal(extractFunding(bundle({ quotes: [{ funding: "post" }] })).explicit, "external");
  const acc = (extra: object) => ({ id: 5, currency: "EUR", accountSummary: "****4242", ...extra });
  const q = (v: boolean) => ({ targetAccount: 5, targetAccountDetailsOwnedByProfile: v });
  assert.equal(extractRecipient(bundle({ accounts: [acc({})], quotes: [q(true)] }))?.ownedByCustomer, true);
  assert.equal(extractRecipient(bundle({ accounts: [acc({})], quotes: [q(false)] }))?.ownedByCustomer, false);
});

test("BS-11 selección del destinatario", () => {
  const a = { id: 5, currency: "EUR", accountSummary: "****4242" };
  assert.equal(
    extractRecipient(bundle({ transfer: { targetRecipientId: 99 }, accounts: [a] }))?.last4,
    "4242",
  );
  const other = { id: 6, currency: "EUR", accountSummary: "****1111" };
  assert.equal(
    extractRecipient(bundle({ accounts: [other, a], quotes: [{ targetAccount: 5 }] }))?.last4,
    "4242",
  );
});

test("detailIdMatches", () => {
  const t = { activityId: "VFJBTlNGRVI6NzAwMDAwMQ==", resourceId: "7000001" };
  assert.equal(detailIdMatches("VFJBTlNGRVI6NzAwMDAwMQ%3D%3D", t), true);
  assert.equal(detailIdMatches("7000001", t), true);
  assert.equal(detailIdMatches("VFJBTlNGRVI6NzAwMDAwMQ==", { activityId: "otro", resourceId: "7000001" }), true);
  assert.equal(detailIdMatches("VFJBTlNGRVI6NzAwMDAxMQ==", t), false);
  assert.equal(detailIdMatches("%E0%A4%A", t), false);
});

test("hasDetailData", () => {
  assert.equal(hasDetailData(emptyDetailBundle()), false);
  assert.equal(hasDetailData(bundle({ quotes: [{}] })), true);
});
