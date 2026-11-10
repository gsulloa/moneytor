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
  assert.equal(d?.kind === "link" && d.fxRateMicro, null);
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
      { kind: "link", tx: tx(), fxRateMicro: null },
      { kind: "pending" },
      { kind: "pending" },
      { kind: "review", candidates: 2, shared: false },
      { kind: "cash" },
    ]),
    { link: 1, pending: 2, review: 1, cash: 1 },
  );
});

function clp(over: Partial<LinkCandidate> = {}): LinkCandidate {
  return tx({
    currency: "CLP",
    accountType: "credit_card",
    accountName: "Visa CLP",
    note: "MERCADONA C/ CAMPOS CR",
    amountMinor: 47141,
    ...over,
  });
}
const rEur = (over: Partial<LinkableReceipt> = {}) => receipt({ totalMinor: 4209, ...over });

test("otra moneda: un candidato dentro de la banda ⇒ link con tasa", () => {
  const d = decide(rEur(), [clp()]);
  assert.equal(d?.kind, "link");
  assert.equal(d?.kind === "link" && d.fxRateMicro, 1120004752);
});

test("otra moneda: fuera de la banda ⇒ pendiente", () => {
  assert.deepEqual(decide(rEur(), [clp({ amountMinor: 30000 })]), { kind: "pending" });
});

test("otra moneda: dos dentro de la banda sin diferencia clara ⇒ review", () => {
  assert.deepEqual(decide(rEur(), [clp({ id: "T1" }), clp({ id: "T2", amountMinor: 47300 })]), {
    kind: "review",
    candidates: 2,
    shared: false,
  });
});

test("otra moneda: dos dentro de la banda con diferencia clara ⇒ link al más cercano", () => {
  const d = decide(rEur(), [clp({ id: "T1" }), clp({ id: "T2", amountMinor: 51000 })]);
  assert.equal(d?.kind === "link" && d.tx.id, "T1");
});

test("misma moneda: monto exacto como hoy y gana sobre FX", () => {
  const d = decide(receipt(), [tx(), clp({ id: "T9", amountMinor: 1382 })]);
  assert.equal(d?.kind === "link" && d.tx.id, "T1");
  assert.equal(d?.kind === "link" && d.fxRateMicro, null);
  assert.deepEqual(decide(receipt(), [tx({ amountMinor: 1235 })]), { kind: "pending" });
});

test("otra moneda: reglas que descartan", () => {
  const bad: Partial<LinkCandidate>[] = [
    { accountType: "cash" },
    { type: "income" },
    { note: "LIDL" },
    { linked: true },
    { occurredAt: "2026-01-08" },
  ];
  for (const over of bad) {
    assert.deepEqual(decide(rEur(), [clp(over)]), { kind: "pending" }, JSON.stringify(over));
  }
});

test("otra moneda: referencia = mediana de candidatos únicos", () => {
  const e = (id: string, on: string) => rEur({ externalId: id, purchasedOn: on, totalMinor: 1000 });
  const m = planReceiptLinks(
    [
      e("A", "2026-01-05"),
      e("B", "2026-01-15"),
      e("C", "2026-01-25"),
      e("D", "2026-02-05"),
    ],
    [
      clp({ id: "TA", occurredAt: "2026-01-05", amountMinor: 10000 }),
      clp({ id: "TB", occurredAt: "2026-01-15", amountMinor: 10100 }),
      clp({ id: "TC", occurredAt: "2026-01-25", amountMinor: 9900 }),
      clp({ id: "TD1", occurredAt: "2026-02-05", amountMinor: 10000 }),
      clp({ id: "TD2", occurredAt: "2026-02-05", amountMinor: 11200 }),
    ],
    RE,
  );
  const link = (k: string) => {
    const d = m.get(k);
    return d?.kind === "link" ? { id: d.tx.id, rate: d.fxRateMicro } : d;
  };
  assert.deepEqual(link("A"), { id: "TA", rate: 1_000_000_000 });
  assert.deepEqual(link("B"), { id: "TB", rate: 1_010_000_000 });
  assert.deepEqual(link("C"), { id: "TC", rate: 990_000_000 });
  assert.deepEqual(link("D"), { id: "TD1", rate: 1_000_000_000 });
});

test("otra moneda: par sin referencia ⇒ review", () => {
  assert.deepEqual(decide(rEur(), [clp({ currency: "USD" })]), {
    kind: "review",
    candidates: 1,
    shared: false,
  });
});

test("otra moneda: dos tickets con el mismo único candidato ⇒ compartido", () => {
  const m = planReceiptLinks(
    [rEur({ externalId: "A" }), rEur({ externalId: "B" })],
    [clp()],
    RE,
  );
  const shared = { kind: "review", candidates: 1, shared: true };
  assert.deepEqual(m.get("A"), shared);
  assert.deepEqual(m.get("B"), shared);
});
