import assert from "node:assert/strict";
import { test } from "node:test";
import { linkCounts, planReceiptLinks } from "./match.ts";
import type { LinkCandidate, LinkableReceipt } from "./match.ts";

const RE = /MERCADONA/;

function receipt(over: Partial<LinkableReceipt> = {}): LinkableReceipt {
  return {
    externalId: "R1",
    receiptId: null,
    purchasedOn: "2026-01-05",
    totalMinor: 1234,
    currency: "EUR",
    paymentMethod: "card",
    ...over,
  };
}
function tx(over: Partial<LinkCandidate> = {}): LinkCandidate {
  return {
    id: "T1",
    occurredAt: "2026-01-05",
    amountMinor: 1234,
    note: "TRANSACCION CONTACTLESS EN MERCADONA VALENCIA",
    type: "expense",
    accountId: "A1",
    accountName: "Santander",
    accountType: "bank",
    currency: "EUR",
    linked: false,
    ...over,
  };
}
const decide = (r: LinkableReceipt, ts: LinkCandidate[]) =>
  planReceiptLinks([r], ts, RE).get(r.externalId);

test("un candidato ⇒ link", () => {
  const d = decide(receipt(), [tx()]);
  assert.equal(d?.kind, "link");
  assert.equal(d?.kind === "link" && d.tx.id, "T1");
});

test("sin candidatos ⇒ pending", () => {
  assert.deepEqual(decide(receipt(), []), { kind: "pending" });
});

test("dos candidatos ⇒ review", () => {
  assert.deepEqual(decide(receipt(), [tx(), tx({ id: "T2" })]), {
    kind: "review",
    candidates: 2,
    shared: false,
  });
});

test("reglas que descartan al candidato", () => {
  assert.equal(decide(receipt(), [tx({ occurredAt: "2026-01-07" })])?.kind, "link");
  const bad: Partial<LinkCandidate>[] = [
    { occurredAt: "2026-01-08" },
    { occurredAt: "2026-01-02" },
    { currency: "USD" },
    { accountType: "cash" },
    { type: "income" },
    { note: "LIDL" },
    { note: null },
    { linked: true },
    { amountMinor: 1235 },
  ];
  for (const over of bad) {
    assert.deepEqual(decide(receipt(), [tx(over)]), { kind: "pending" }, JSON.stringify(over));
  }
});

test("glosa en minúsculas o con tilde", () => {
  assert.equal(decide(receipt(), [tx({ note: "compra mercadona" })])?.kind, "link");
  assert.equal(decide(receipt(), [tx({ note: "Compra Mercadoná" })])?.kind, "link");
});

test("dos tickets con el mismo único candidato ⇒ ambos review compartido", () => {
  const m = planReceiptLinks(
    [receipt({ externalId: "A" }), receipt({ externalId: "B" })],
    [tx()],
    RE,
  );
  const shared = { kind: "review", candidates: 1, shared: true };
  assert.deepEqual(m.get("A"), shared);
  assert.deepEqual(m.get("B"), shared);
});

test("único candidato de A que también es candidato de B (con otro) ⇒ A link, B review", () => {
  // T2 queda fuera de la ventana de A (±2 días) pero dentro de la de B.
  const m = planReceiptLinks(
    [
      receipt({ externalId: "A", purchasedOn: "2026-01-01" }),
      receipt({ externalId: "B", purchasedOn: "2026-01-03" }),
    ],
    [tx({ id: "T1", occurredAt: "2026-01-02" }), tx({ id: "T2", occurredAt: "2026-01-05" })],
    RE,
  );
  assert.equal(m.get("A")?.kind, "link");
  assert.deepEqual(m.get("B"), { kind: "review", candidates: 2, shared: false });
});

test("efectivo no busca ni cuenta como compartido", () => {
  const m = planReceiptLinks(
    [receipt({ externalId: "C", paymentMethod: "cash" }), receipt({ externalId: "K" })],
    [tx()],
    RE,
  );
  assert.deepEqual(m.get("C"), { kind: "cash" });
  assert.equal(m.get("K")?.kind, "link");
});

test("linkCounts", () => {
  assert.deepEqual(
    linkCounts([
      { kind: "link", tx: tx() },
      { kind: "pending" },
      { kind: "pending" },
      { kind: "review", candidates: 2, shared: false },
      { kind: "cash" },
    ]),
    { link: 1, pending: 2, review: 1, cash: 1 },
  );
});
