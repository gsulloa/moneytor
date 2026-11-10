import assert from "node:assert/strict";
import { test } from "node:test";
import type { ParsedReceipt } from "../../../src/lib/receipt-formats/index.ts";
import { externalIdsToCheck, planReceipts, receiptsToCreate } from "./plan.ts";
import type { ReceiptOutcome } from "./plan.ts";

function parsed(externalId: string, purchasedOn = "2026-01-05"): ReceiptOutcome {
  const receipt: ParsedReceipt = {
    merchant: "mercadona",
    externalId,
    storeCode: "4567",
    purchasedOn,
    purchasedTime: "10:00",
    currency: "EUR",
    totalMinor: 1234,
    paymentMethod: "card",
    items: [],
  };
  return { kind: "parsed", sourceId: `s-${externalId}`, receivedAt: "2026-01-05T10:00:00.000Z", receipt };
}

const madrid = (iso: string) => iso.slice(0, 10);

test("create, skip:existing, skip:duplicado y review", () => {
  const failed: ReceiptOutcome = {
    kind: "failed",
    sourceId: "x",
    receivedAt: "2026-01-02T08:00:00.000Z",
    errors: ["a", "b"],
  };
  const { rows, counts } = planReceipts(
    [parsed("A"), parsed("B"), parsed("A"), failed],
    new Set(["B"]),
    madrid,
  );
  assert.deepEqual(
    rows.map((r) => r.action),
    ["review", "create", "skip:existing", "skip:duplicado"],
  );
  assert.equal(rows[0].detail, "a; b");
  assert.equal(rows[0].date, "2026-01-02");
  assert.equal(rows[0].totalMinor, null);
  assert.equal(rows[0].externalId, null);
  assert.deepEqual(
    rows.slice(1).map((r) => r.externalId),
    ["A", "B", "A"],
  );
  assert.deepEqual(counts, { create: 1, existing: 1, duplicate: 1, review: 1 });
});

test("externalIdsToCheck sin repetidos", () => {
  assert.deepEqual(externalIdsToCheck([parsed("A"), parsed("A"), parsed("B")]), ["A", "B"]);
});

test("receiptsToCreate devuelve la primera aparición de los nuevos", () => {
  const out = receiptsToCreate([parsed("A"), parsed("B"), parsed("A")], new Set(["B"]));
  assert.deepEqual(
    out.map((r) => r.externalId),
    ["A"],
  );
});
