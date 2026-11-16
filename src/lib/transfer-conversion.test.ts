import { test } from "node:test";
import assert from "node:assert/strict";
import {
  conversionDirection,
  convertToTransferInputSchema,
  diagnoseCreateConversion,
  diagnosePairConversion,
  oppositeEntryType,
  rankConversionCandidates,
  revertedType,
  type ConversionCandidate,
  type ConversionRow,
} from "./transfer-conversion.ts";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

test("direction, reverted type and opposite type round trip", () => {
  assert.equal(conversionDirection("expense"), "out");
  assert.equal(conversionDirection("income"), "in");
  assert.equal(revertedType(conversionDirection("expense")), "expense");
  assert.equal(revertedType(conversionDirection("income")), "income");
  assert.equal(oppositeEntryType("expense"), "income");
  assert.equal(oppositeEntryType("income"), "expense");
});

const source = { amountMinor: 60000, currency: "EUR", occurredAt: "2026-10-18" };
const cand = (over: Partial<ConversionCandidate>): ConversionCandidate => ({
  id: "c1",
  type: "income",
  accountId: "b",
  accountName: "Billetera B",
  accountArchived: false,
  currency: "EUR",
  amountMinor: 60000,
  occurredAt: "2026-10-20",
  note: null,
  categoryName: null,
  ...over,
});

test("rank: exact first, same-currency mismatch dropped, fx in band before out of band", () => {
  // 600,00 EUR vs CLP sin decimales: 600000 CLP = 1.000 CLP/EUR (en banda); 60000 CLP = 100 CLP/EUR (fuera).
  const ranked = rankConversionCandidates(source, [
    cand({ id: "clp-out", currency: "CLP", amountMinor: 60000, occurredAt: "2026-10-18" }),
    cand({ id: "clp-in", currency: "CLP", amountMinor: 600000, occurredAt: "2026-10-20" }),
    cand({ id: "eur-bad", amountMinor: 59000 }),
    cand({ id: "eur-ok" }),
  ]);
  assert.deepEqual(
    ranked.map((c) => c.id),
    ["eur-ok", "clp-in", "clp-out"],
  );
  assert.equal(ranked[0].match, "exact");
  assert.equal(ranked[0].daysApart, 2);
  assert.equal(ranked[1].rate?.inBand, true);
  assert.equal(ranked[2].rate?.inBand, false);
  assert.match(ranked[1].rate?.text ?? "", /CLP\/EUR/);
});

test("rank: pair without band has null rate", () => {
  const [c] = rankConversionCandidates(source, [cand({ id: "gbp", currency: "GBP" })]);
  assert.equal(c.match, "fx");
  assert.equal(c.rate, null);
});

const row = (over: Partial<ConversionRow>): ConversionRow => ({
  id: UUID_A,
  type: "expense",
  accountId: "acc-a",
  accountCurrency: "CLP",
  amountMinor: 10000,
  transferGroupId: null,
  reversalGroupId: null,
  ...over,
});

test("diagnosePairConversion covers each reason", () => {
  const s = row({});
  const c = row({ id: UUID_B, type: "income", accountId: "acc-b" });
  assert.equal(diagnosePairConversion(undefined, c), "not_found");
  assert.equal(diagnosePairConversion(s, undefined), "not_found");
  assert.equal(diagnosePairConversion(s, { ...c, type: "transfer" }), "not_entry");
  assert.equal(diagnosePairConversion(s, { ...c, transferGroupId: UUID_C }), "not_entry");
  assert.equal(diagnosePairConversion(s, { ...c, reversalGroupId: UUID_C }), "reversed");
  assert.equal(diagnosePairConversion(s, { ...c, type: "expense" }), "same_type");
  assert.equal(diagnosePairConversion(s, { ...c, accountId: "acc-a" }), "same_account");
  assert.equal(diagnosePairConversion(s, { ...c, amountMinor: 9000 }), "amount_mismatch");
  assert.equal(diagnosePairConversion(s, c), "conflict");
  assert.equal(
    diagnosePairConversion(s, { ...c, accountCurrency: "EUR", amountMinor: 9000 }),
    "conflict",
  );
});

test("diagnoseCreateConversion covers each reason", () => {
  const s = row({});
  const t = { id: "acc-b", currency: "CLP", archived: false };
  const input = { accountId: "acc-b", currency: "CLP", amountMinor: 10000 };
  assert.equal(diagnoseCreateConversion(undefined, t, input), "not_found");
  assert.equal(diagnoseCreateConversion(row({ type: "transfer" }), t, input), "not_entry");
  assert.equal(diagnoseCreateConversion(row({ reversalGroupId: UUID_C }), t, input), "reversed");
  assert.equal(diagnoseCreateConversion(s, undefined, input), "account_invalid");
  assert.equal(diagnoseCreateConversion(s, { ...t, id: "acc-a" }, input), "same_account");
  assert.equal(diagnoseCreateConversion(s, { ...t, archived: true }, input), "account_archived");
  assert.equal(diagnoseCreateConversion(s, { ...t, currency: "EUR" }, input), "currency_changed");
  assert.equal(
    diagnoseCreateConversion(s, t, { ...input, amountMinor: 9000 }),
    "amount_mismatch",
  );
  assert.equal(diagnoseCreateConversion(s, t, input), "conflict");
});

test("convertToTransferInputSchema validation", () => {
  assert.equal(
    convertToTransferInputSchema.safeParse({ mode: "pair", sourceId: UUID_A, counterpartId: UUID_A })
      .success,
    false,
  );
  assert.equal(
    convertToTransferInputSchema.safeParse({ mode: "pair", sourceId: UUID_A, counterpartId: UUID_B })
      .success,
    true,
  );
  const create = {
    mode: "create",
    sourceId: UUID_A,
    accountId: UUID_B,
    amount: "600,00",
    occurredAt: "2026-10-18",
  };
  assert.equal(convertToTransferInputSchema.safeParse(create).success, true);
  assert.equal(convertToTransferInputSchema.safeParse({ ...create, extra: 1 }).success, false);
});
