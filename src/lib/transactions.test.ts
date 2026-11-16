import { test } from "node:test";
import assert from "node:assert/strict";
import { transferLegs, type TransactionListItem } from "./transactions.ts";

const A = { id: "a", name: "Banco", currency: "CLP", archived: false } as const;
const B = { id: "b", name: "Dólares", currency: "USD", archived: false } as const;

function item(over: Partial<TransactionListItem>): TransactionListItem {
  return {
    id: "t1",
    type: "transfer",
    amountMinor: 10000,
    occurredAt: "2026-01-01",
    note: null,
    source: null,
    account: A,
    category: null,
    transferGroupId: "g1",
    transferDirection: "out",
    counterpart: {
      accountId: "b",
      accountName: "Dólares",
      currency: "USD",
      archived: false,
      amountMinor: 11,
    },
    receiptId: null,
    reversal: null,
    appConverted: false,
    ...over,
  };
}

const expected = {
  from: { accountId: "a", accountName: "Banco", currency: "CLP", archived: false, amountMinor: 10000 },
  to: { accountId: "b", accountName: "Dólares", currency: "USD", archived: false, amountMinor: 11 },
};

test("transferLegs from the out leg", () => {
  assert.deepEqual(transferLegs(item({})), expected);
});

test("transferLegs from the in leg", () => {
  const t = item({
    transferDirection: "in",
    account: B,
    amountMinor: 11,
    counterpart: {
      accountId: "a",
      accountName: "Banco",
      currency: "CLP",
      archived: false,
      amountMinor: 10000,
    },
  });
  assert.deepEqual(transferLegs(t), expected);
});

test("transferLegs is null for non-transfer rows", () => {
  assert.equal(
    transferLegs(item({ type: "expense", transferDirection: null, counterpart: null })),
    null,
  );
});

test("transferLegs is null without counterpart", () => {
  assert.equal(transferLegs(item({ counterpart: null })), null);
});
