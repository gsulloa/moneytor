import assert from "node:assert/strict";
import { test } from "node:test";
import { REVIEW_CODES, planSync } from "./engine.ts";
import type { ExistingTx, LinkedAccount, PlanInput, SyncAction } from "./engine.ts";
import type { ExternalMovement } from "./types.ts";

const RANGE = { from: "2026-10-01", to: "2026-11-05" };

function acc(id: string, currency = "CLP", name = `Cuenta ${id}`): LinkedAccount {
  return {
    externalRef: `ref-${id}`,
    accountId: id,
    accountName: name,
    currency,
    external: { ref: `ref-${id}`, name, kind: "checking", currency },
  };
}
const A = acc("A");
const B = acc("B");

let seq = 0;
function mv(over: Partial<ExternalMovement> = {}): ExternalMovement {
  seq++;
  return {
    externalId: `m${seq}`,
    date: "2026-10-20",
    amountMinor: BigInt(10000),
    direction: "out",
    description: "COMPRA X",
    status: "posted",
    ...over,
  };
}
function tx(over: Partial<ExistingTx> = {}): ExistingTx {
  seq++;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    accountId: "A",
    accountName: "Cuenta A",
    accountCurrency: "CLP",
    type: "expense",
    transferDirection: null,
    amountMinor: 10000,
    occurredAt: "2026-10-20",
    externalId: null,
    source: null,
    note: null,
    createdByBankSync: false,
    ...over,
  };
}
function plan(
  items: { account: LinkedAccount; movement: ExternalMovement }[],
  over: Partial<PlanInput> = {},
) {
  return planSync({
    range: RANGE,
    includePending: false,
    items,
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: () => ({ via: "respaldo", categoryId: null, name: "Por categorizar" }),
    ...over,
  });
}
const reviews = (p: ReturnType<typeof plan>) =>
  p.actions.filter((a): a is Extract<SyncAction, { kind: "review" }> => a.kind === "review");

test("varios sin enlazar: link_ambiguous con los ids", () => {
  const t1 = tx({ occurredAt: "2026-10-19" });
  const t2 = tx({ occurredAt: "2026-10-21" });
  const r = reviews(plan([{ account: A, movement: mv() }], { windowTxs: [t1, t2] }));
  assert.equal(r.length, 1);
  assert.equal(r[0].code, "link_ambiguous");
  assert.deepEqual([...r[0].candidateIds].sort(), [t1.id, t2.id].sort());
});

test("contraparte manual: counterpart_manual con su id", () => {
  const manual = tx({ accountId: "B", accountName: "Cuenta B", type: "income" });
  const r = reviews(
    plan([{ account: A, movement: mv({ description: "TRANSFERENCIA A TERCEROS" }) }], {
      windowTxs: [manual],
    }),
  );
  assert.equal(r.length, 1);
  assert.equal(r[0].code, "counterpart_manual");
  assert.deepEqual(r[0].candidateIds, [manual.id]);
});

test("varias contrapartes: counterpart_ambiguous con los 2 ids", () => {
  const t1 = tx({ accountId: "B", accountName: "Cuenta B", type: "income" });
  const t2 = tx({ accountId: "C", accountName: "Cuenta C", type: "income" });
  const r = reviews(
    plan([{ account: A, movement: mv({ description: "TRANSFERENCIA A TERCEROS" }) }], {
      windowTxs: [t1, t2],
    }),
  );
  assert.equal(r.length, 1);
  assert.equal(r[0].code, "counterpart_ambiguous");
  assert.deepEqual([...r[0].candidateIds].sort(), [t1.id, t2.id].sort());
});

test("reviewReason del proveedor: provider_flag", () => {
  const r = reviews(plan([{ account: A, movement: mv({ reviewReason: "Sin detalle" }) }]));
  assert.equal(r[0].code, "provider_flag");
  assert.deepEqual(r[0].candidateIds, []);
});

test("monto cero: invalid_amount", () => {
  const r = reviews(plan([{ account: A, movement: mv({ amountMinor: BigInt(0) }) }]));
  assert.equal(r[0].code, "invalid_amount");
  assert.deepEqual(r[0].candidateIds, []);
});

test("transferencia ambigua en el lote: transfer_ambiguous", () => {
  const items = [
    { account: A, movement: mv({ description: "TRANSFERENCIA", direction: "out" }) },
    { account: A, movement: mv({ description: "TRANSFERENCIA", direction: "out" }) },
    { account: B, movement: mv({ description: "TRANSFERENCIA", direction: "in" }) },
    { account: B, movement: mv({ description: "TRANSFERENCIA", direction: "in" }) },
  ];
  const r = reviews(plan(items));
  assert.ok(r.length >= 1);
  for (const a of r) {
    assert.equal(a.code, "transfer_ambiguous");
    assert.deepEqual(a.candidateIds, []);
  }
});

test("traspaso propio sin contraparte: own_transfer_unmatched", () => {
  const r = reviews(
    plan([
      {
        account: A,
        movement: mv({ direction: "in", description: "TRANSFERENCIA INMEDIATA DE TITULAR FICTICIO", ownTransfer: true }),
      },
    ]),
  );
  assert.equal(r.length, 1);
  assert.equal(r[0].code, "own_transfer_unmatched");
  assert.deepEqual(r[0].candidateIds, []);
  assert.ok((REVIEW_CODES as readonly string[]).includes("own_transfer_unmatched"));
});

test("todos los códigos emitidos pertenecen a REVIEW_CODES", () => {
  const t1 = tx({ occurredAt: "2026-10-19" });
  const t2 = tx({ occurredAt: "2026-10-21" });
  const p = plan(
    [
      { account: A, movement: mv() },
      { account: A, movement: mv({ amountMinor: BigInt(0) }) },
      { account: A, movement: mv({ reviewReason: "x" }) },
    ],
    { windowTxs: [t1, t2] },
  );
  for (const a of reviews(p)) {
    assert.ok((REVIEW_CODES as readonly string[]).includes(a.code));
  }
});
