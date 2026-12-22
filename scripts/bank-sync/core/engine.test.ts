import assert from "node:assert/strict";
import { test } from "node:test";
import { fxDateRank, fxLag, fxWindowOk, isBridgeAdoption, planSync, windowTxsRange } from "./engine.ts";
import type { ExistingTx, LinkedAccount, PlanInput } from "./engine.ts";
import { buildFxBands } from "./fx.ts";
import type { ExternalMovement } from "./provider.ts";

const RANGE = { from: "2025-08-01", to: "2025-09-05" };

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
    date: "2025-08-20",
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
    id: `t${seq}`,
    accountId: "A",
    accountName: "Cuenta A",
    accountCurrency: "CLP",
    type: "expense",
    transferDirection: null,
    amountMinor: 10000,
    occurredAt: "2025-08-20",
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
const kinds = (p: ReturnType<typeof plan>) => p.actions.map((a) => a.kind);

test("pendiente se omite; con includePending se crea", () => {
  const items = [{ account: A, movement: mv({ status: "pending" }) }];
  assert.deepEqual(kinds(plan(items)), ["skip:pending"]);
  assert.deepEqual(kinds(plan(items, { includePending: true })), ["create"]);
});

test("cuotas: 2/6 se omite; 1/6 crea con nota (6 cuotas)", () => {
  const p = plan([
    { account: A, movement: mv({ installments: { current: 2, total: 6 } }) },
    { account: A, movement: mv({ description: "COMPRA", installments: { current: 1, total: 6 } }) },
  ]);
  assert.deepEqual(kinds(p).sort(), ["create", "skip:installment"]);
  assert.equal(p.creates[0].note, "COMPRA (6 cuotas)");
});

test("clave existente se omite; el mismo externalId en otra cuenta no", () => {
  const p = plan(
    [
      { account: A, movement: mv({ externalId: "x" }) },
      { account: B, movement: mv({ externalId: "x" }) },
    ],
    { existingExternalKeys: new Set(["A|x"]) },
  );
  const byAcc = Object.fromEntries(p.actions.map((a) => [(a as { item: { account: LinkedAccount } }).item.account.accountId, a.kind]));
  assert.deepEqual(byAcc, { A: "skip:existing", B: "create" });
});

test("duplicado dentro del lote: el segundo va a review", () => {
  const p = plan([
    { account: A, movement: mv({ externalId: "dup", date: "2025-08-10" }) },
    { account: A, movement: mv({ externalId: "dup", date: "2025-08-11" }) },
  ]);
  assert.deepEqual(kinds(p), ["create", "review"]);
});

test("link: ventana de 3 días, ambigüedad y compatibilidad", () => {
  const m = (date: string) => [{ account: A, movement: mv({ date }) }];
  assert.deepEqual(kinds(plan(m("2025-08-23"), { windowTxs: [tx()] })), ["link:existing"]);
  assert.deepEqual(kinds(plan(m("2025-08-24"), { windowTxs: [tx()] })), ["create"]);
  assert.deepEqual(kinds(plan(m("2025-08-20"), { windowTxs: [tx(), tx({ occurredAt: "2025-08-21" })] })), ["review"]);
  const leg = tx({ type: "transfer", transferDirection: "out" });
  assert.deepEqual(kinds(plan(m("2025-08-20"), { windowTxs: [leg] })), ["link:existing"]);
  assert.deepEqual(kinds(plan(m("2025-08-20"), { windowTxs: [tx({ type: "income" })] })), ["create"]);
  assert.deepEqual(kinds(plan(m("2025-08-20"), { windowTxs: [tx({ externalId: "z" })] })), ["create"]);
  const p = plan(m("2025-08-20"), { windowTxs: [tx()] });
  assert.equal(p.links.length, 1);
  assert.equal(p.counts.link, 1);
});

test("dos movimientos que reclaman el mismo candidato van a review", () => {
  const p = plan(
    [
      { account: A, movement: mv({ date: "2025-08-20" }) },
      { account: A, movement: mv({ date: "2025-08-21" }) },
    ],
    { windowTxs: [tx()] },
  );
  assert.deepEqual(kinds(p), ["review", "review"]);
});

const payOut = (over: Partial<ExternalMovement> = {}) =>
  mv({ description: "PAGO TARJETA CMR", date: "2025-08-20", ...over });
const payIn = (over: Partial<ExternalMovement> = {}) =>
  mv({ description: "PAGO RECIBIDO", direction: "in", date: "2025-08-21", ...over });

test("transferencia: misma moneda, mismo monto, glosa y ±3 días", () => {
  const p = plan([
    { account: A, movement: payOut() },
    { account: B, movement: payIn() },
  ]);
  assert.deepEqual(kinds(p), ["transfer"]);
  assert.equal(p.counts.transfer, 1);
  assert.equal(p.transfers[0].occurredAt, "2025-08-20");
  assert.equal(p.transfers[0].out.accountId, "A");
  assert.equal(p.transfers[0].in.accountId, "B");

  const noHint = plan([
    { account: A, movement: mv({ date: "2025-08-20" }) },
    { account: B, movement: mv({ direction: "in", date: "2025-08-21" }) },
  ]);
  assert.deepEqual(kinds(noHint), ["create", "create"]);
  const diffAmount = plan([
    { account: A, movement: payOut() },
    { account: B, movement: payIn({ amountMinor: BigInt(999) }) },
  ]);
  assert.deepEqual(kinds(diffAmount), ["create", "create"]);
  const far = plan([
    { account: A, movement: payOut() },
    { account: B, movement: payIn({ date: "2025-08-24" }) },
  ]);
  assert.deepEqual(kinds(far), ["create", "create"]);
  const same = plan([
    { account: A, movement: payOut() },
    { account: A, movement: payIn() },
  ]);
  assert.ok(!kinds(same).includes("transfer"));
});

test("transferencia entre monedas distintas", () => {
  const usd = acc("U", "USD");
  const strong = plan([
    { account: A, movement: mv({ externalId: "same", date: "2025-08-20" }) },
    { account: usd, movement: mv({ externalId: "same", direction: "in", date: "2025-08-20", amountMinor: BigInt(11) }) },
  ]);
  assert.deepEqual(kinds(strong), ["transfer"]);
  const bothHints = plan([
    { account: A, movement: payOut() },
    // 10.000 CLP / 10,00 USD = 1.000 CLP/USD (en banda)
    { account: usd, movement: payIn({ amountMinor: BigInt(1000) }) },
  ]);
  assert.deepEqual(kinds(bothHints), ["transfer"]);
  const oneHint = plan([
    { account: A, movement: payOut() },
    { account: usd, movement: mv({ direction: "in", date: "2025-08-21", amountMinor: BigInt(11) }) },
  ]);
  assert.deepEqual(kinds(oneHint), ["create", "create"]);
});

test("un out con dos in posibles: los tres van a review", () => {
  const c = acc("C");
  const p = plan([
    { account: A, movement: payOut() },
    { account: B, movement: payIn() },
    { account: c, movement: payIn() },
  ]);
  assert.deepEqual(kinds(p), ["review", "review", "review"]);
});

test("contraparte suelta en la base: review solo con glosa y misma moneda", () => {
  const loose = tx({ accountId: "B", accountName: "Cuenta B", type: "income", occurredAt: "2025-08-22" });
  const withHint = plan([{ account: A, movement: payOut() }], { windowTxs: [loose] });
  assert.deepEqual(kinds(withHint), ["review"]);
  const noHint = plan([{ account: A, movement: mv({ date: "2025-08-20" }) }], { windowTxs: [loose] });
  assert.deepEqual(kinds(noHint), ["create"]);
  const otherCurrency = plan([{ account: A, movement: payOut() }], {
    windowTxs: [{ ...loose, accountCurrency: "USD" }],
  });
  assert.deepEqual(kinds(otherCurrency), ["create"]);
});

test("validación: fecha fuera de rango, monto 0 y monto sobre MAX_SAFE_INTEGER", () => {
  const p = plan([
    { account: A, movement: mv({ date: "2025-07-01" }) },
    { account: A, movement: mv({ amountMinor: BigInt(0) }) },
    { account: A, movement: mv({ amountMinor: BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1) }) },
  ]);
  assert.deepEqual(kinds(p), ["review", "review", "review"]);
});

test("counts cuadran y el orden es determinista", () => {
  const items = [
    { account: A, movement: mv({ date: "2025-08-12", status: "pending" }) },
    { account: A, movement: mv({ date: "2025-08-05" }) },
    { account: B, movement: payIn() },
    { account: A, movement: payOut() },
    { account: B, movement: mv({ date: "2025-08-05" }) },
  ];
  const p1 = plan(items);
  const p2 = plan([...items].reverse());
  assert.deepEqual(
    p1.actions.map((a) => [a.kind, a.reason]),
    p2.actions.map((a) => [a.kind, a.reason]),
  );
  const c = p1.counts;
  assert.equal(
    c.create + c.link + c.transfer + c.convert + c.skipExisting + c.skipPending + c.skipInstallment + c.review,
    p1.actions.length,
  );
  assert.equal(c.transfer, 1);
  assert.equal(c.skipPending, 1);
  assert.equal(c.create, 2);
});

// --- D9: conversión de la pata suelta creada por bank-sync ---
const out20 = (over: Partial<ExternalMovement> = {}) =>
  mv({ description: "TRANSFERENCIA A CUENTA PROPIA", direction: "out", date: "2025-08-20", amountMinor: BigInt(50000), ...over });
const in22 = (over: Partial<ExternalMovement> = {}) =>
  mv({ description: "TRANSFERENCIA RECIBIDA", direction: "in", date: "2025-08-22", amountMinor: BigInt(50000), ...over });
const looseA = (over: Partial<ExistingTx> = {}) =>
  tx({
    accountId: "A",
    accountName: "Cuenta A",
    type: "expense",
    amountMinor: 50000,
    occurredAt: "2025-08-20",
    externalId: "d9-a-001",
    createdByBankSync: true,
    ...over,
  });

test("D9: gasto suelto de bank-sync + ingreso con glosa en otra cuenta → convert:transfer", () => {
  const p = plan([{ account: B, movement: in22({ externalId: "d9-b-001" }) }], { windowTxs: [looseA()] });
  assert.deepEqual(kinds(p), ["convert:transfer"]);
  assert.equal(p.counts.convert, 1);
  assert.equal(p.conversions.length, 1);
  const c = p.conversions[0];
  assert.equal(c.existing.type, "expense");
  assert.equal(c.newDirection, "in");
  assert.equal(c.newLeg.accountId, "B");
  assert.equal(c.newLeg.externalId, "d9-b-001");
  assert.deepEqual([p.creates.length, p.transfers.length, p.links.length], [0, 0, 0]);
});

test("D9: dirección inversa (existente ingreso en B, movimiento out en A)", () => {
  const existing = looseA({ accountId: "B", accountName: "Cuenta B", type: "income", occurredAt: "2025-08-22" });
  const p = plan([{ account: A, movement: out20({ date: "2025-08-21" }) }], { windowTxs: [existing] });
  assert.deepEqual(kinds(p), ["convert:transfer"]);
  assert.equal(p.conversions[0].newDirection, "out");
  assert.equal(p.conversions[0].existing.type, "income");
});

test("D9: pata manual (sin external_id) queda en review", () => {
  const p = plan([{ account: B, movement: in22() }], {
    windowTxs: [looseA({ createdByBankSync: false, externalId: null })],
  });
  assert.deepEqual(kinds(p), ["review"]);
  assert.match(p.actions[0].reason, /no creó bank-sync/);
  assert.match(p.actions[0].reason, /Convertir en transferencia/);
});

test("D9: pata manual enlazada (con external_id) queda en review", () => {
  const p = plan([{ account: B, movement: in22() }], {
    windowTxs: [looseA({ createdByBankSync: false, externalId: "x" })],
  });
  assert.deepEqual(kinds(p), ["review"]);
});

test("D9: nunca propone una pata que ya es transferencia", () => {
  const p = plan([{ account: B, movement: in22() }], {
    windowTxs: [looseA({ type: "transfer", transferDirection: "out" })],
  });
  assert.deepEqual(kinds(p), ["create"]);
});

test("D9: nunca convierte una pata en un grupo de reverso (#110)", () => {
  const p = plan([{ account: B, movement: in22() }], { windowTxs: [looseA({ reversed: true })] });
  assert.deepEqual(kinds(p), ["create"]);
});

test("D9: ventana de 3 días, monto distinto y falta de glosa no convierten", () => {
  const far = plan([{ account: B, movement: in22({ date: "2025-08-24" }) }], {
    windowTxs: [looseA({ occurredAt: "2025-08-20" })],
  });
  assert.deepEqual(kinds(far), ["create"]);
  const amount = plan([{ account: B, movement: in22({ amountMinor: BigInt(49999) }) }], { windowTxs: [looseA()] });
  assert.deepEqual(kinds(amount), ["create"]);
  const noHint = plan([{ account: B, movement: in22({ description: "ABONO VARIOS" }) }], { windowTxs: [looseA()] });
  assert.deepEqual(kinds(noHint), ["create"]);
});

test("D9: entre monedas exige glosa también en la nota existente", () => {
  const w = acc("W", "USD");
  // 50.000 CLP / 49,99 USD ≈ 1.000 CLP/USD (en banda)
  const wise = mv({ description: "WISE CARGA DE SALDO", direction: "in", date: "2025-08-22", amountMinor: BigInt(4999) });
  const withNote = plan([{ account: w, movement: wise }], {
    windowTxs: [looseA({ note: "TRANSFERENCIA A WISE" })],
  });
  assert.deepEqual(kinds(withNote), ["convert:transfer"]);
  const noNote = plan([{ account: w, movement: wise }], { windowTxs: [looseA({ note: "COMPRA X" })] });
  assert.deepEqual(kinds(noNote), ["create"]);
});

test("D9: ambigüedad → review; dos movimientos que reclaman la misma pata → ambos review", () => {
  const two = plan([{ account: B, movement: in22() }], {
    windowTxs: [looseA(), looseA({ externalId: "d9-a-009" })],
  });
  assert.deepEqual(kinds(two), ["review"]);
  const c = acc("C");
  const same = plan(
    [
      { account: B, movement: in22() },
      { account: c, movement: in22() },
    ],
    { windowTxs: [looseA()] },
  );
  assert.deepEqual(kinds(same), ["review", "review"]);
});

test("D9: si el lote trae ambas patas gana transfer", () => {
  const p = plan(
    [
      { account: A, movement: out20({ date: "2025-08-21" }) },
      { account: B, movement: in22() },
    ],
    { windowTxs: [looseA()] },
  );
  assert.deepEqual(kinds(p), ["transfer"]);
});

// --- Pares sintéticos de regresión ---
// El motor ya los empareja; estos tests fijan ese comportamiento. El bug real fue de enlace
// (tarjeta y cuenta corriente en la misma cuenta de moneytor), no del motor.
function accOfKind(id: string, kind: "checking" | "credit_card", name: string): LinkedAccount {
  return {
    externalRef: `ref-${id}`,
    accountId: id,
    accountName: name,
    currency: "CLP",
    external: { ref: `ref-${id}`, name, kind, currency: "CLP" },
  };
}

test("real: CARGO POR PAGO TC (CC) y PAGO PESOS TEF PAGO NORMAL (TC) se emparejan como transferencia", () => {
  const cc = accOfKind("CC", "checking", "Cuenta Corriente");
  const tc = accOfKind("TC", "credit_card", "Visa");
  const p = plan([
    {
      account: cc,
      movement: mv({
        description: "CARGO POR PAGO TC",
        direction: "out",
        amountMinor: BigInt(300000),
        date: "2025-08-10",
      }),
    },
    {
      account: tc,
      movement: mv({
        description: "PAGO PESOS TEF PAGO NORMAL",
        direction: "in",
        amountMinor: BigInt(300000),
        date: "2025-08-13",
      }),
    },
  ]);
  assert.deepEqual(kinds(p), ["transfer"]);
  assert.equal(p.transfers[0].out.accountId, "CC");
  assert.equal(p.transfers[0].in.accountId, "TC");
  assert.equal(p.transfers[0].occurredAt, "2025-08-10");
});

test("real: los mismos movimientos en la misma cuenta de moneytor no se emparejan (bug de enlace)", () => {
  const p = plan([
    {
      account: A,
      movement: mv({
        description: "CARGO POR PAGO TC",
        direction: "out",
        amountMinor: BigInt(300000),
        date: "2025-08-10",
      }),
    },
    {
      account: A,
      movement: mv({
        description: "PAGO PESOS TEF PAGO NORMAL",
        direction: "in",
        amountMinor: BigInt(300000),
        date: "2025-08-13",
      }),
    },
  ]);
  assert.deepEqual(kinds(p), ["create", "create"]);
});

test("real: PAGO TARJETA DE CREDITO (CC Banco de Chile) y PAGO TARJETA CMR en el mismo lote", () => {
  const cc = accOfKind("CC", "checking", "Cuenta Corriente");
  const cmr = accOfKind("CMR", "credit_card", "CMR");
  const p = plan([
    {
      account: cc,
      movement: mv({
        description: "PAGO TARJETA DE CREDITO",
        direction: "out",
        amountMinor: BigInt(150000),
        date: "2025-08-20",
      }),
    },
    {
      account: cmr,
      movement: mv({
        description: "PAGO TARJETA CMR",
        direction: "in",
        amountMinor: BigInt(150000),
        date: "2025-08-17",
      }),
    },
  ]);
  assert.deepEqual(kinds(p), ["transfer"]);
});

test("real: solo la CMR en el lote y la CC ya creada por bank-sync → convert:transfer", () => {
  const cmr = accOfKind("CMR", "credit_card", "CMR");
  const p = plan(
    [
      {
        account: cmr,
        movement: mv({
          description: "PAGO TARJETA CMR",
          direction: "in",
          amountMinor: BigInt(150000),
          date: "2025-08-17",
        }),
      },
    ],
    {
      windowTxs: [
        tx({
          id: "cc-exp",
          accountId: "CC",
          accountName: "Cuenta Corriente",
          type: "expense",
          amountMinor: 150000,
          occurredAt: "2025-08-20",
          externalId: "cc:x",
          note: "PAGO TARJETA DE CREDITO",
          createdByBankSync: true,
        }),
      ],
    },
  );
  assert.deepEqual(kinds(p), ["convert:transfer"]);
});

// --- Synthetic regression scenarios: desambiguación de transferencias ---
function exampleAcc(
  id: string,
  name: string,
  kind: "checking" | "credit_card",
  currency: string,
): LinkedAccount {
  return {
    externalRef: `ref-${id}`,
    accountId: id,
    accountName: name,
    currency,
    external: { ref: `ref-${id}`, name, kind, currency },
  };
}
const BCH = exampleAcc("bch-cc", "Banco Chile", "checking", "CLP");
const VI_CLP = exampleAcc("bch-vi-clp", "Visa Infinite CLP", "credit_card", "CLP");
const VI_USD = exampleAcc("bch-vi-usd", "Visa Infinite USD", "credit_card", "USD");
const VP_CLP = exampleAcc("bch-vp-clp", "Visa Platinum CLP", "credit_card", "CLP");
const example = (
  account: LinkedAccount,
  externalId: string,
  date: string,
  direction: "in" | "out",
  amount: number,
  description: string,
) => ({ account, movement: mv({ externalId, date, direction, amountMinor: BigInt(amount), description }) });
const EXAMPLE_ITEMS = [
  example(BCH, "cc-1", "2025-09-02", "out", 300000, "CARGO POR PAGO TC"),
  example(BCH, "cc-2", "2025-09-02", "out", 45000, "CARGO POR PAGO TC"),
  example(BCH, "cc-3", "2025-09-02", "out", 400000, "PAGO TARJETA DE CREDITO"),
  example(BCH, "cc-4", "2025-09-02", "out", 1000, "TRASPASO A:COMERCIO DEMOSTRACION"),
  example(BCH, "cc-5", "2025-09-02", "out", 1200000, "TRASPASO A:WISE CHILE SPA"),
  example(BCH, "cc-6", "2025-09-02", "out", 1400000, "TRASPASO A:TITULAR EJEMPLO"),
  example(VI_CLP, "vi-clp-1", "2025-08-30", "in", 300000, "PAGO PESOS TEF PAGO NORMAL"),
  example(VP_CLP, "vp-clp-1", "2025-08-30", "in", 45000, "PAGO PESOS TEF PAGO NORMAL"),
  example(VI_USD, "vi-usd-1", "2025-08-30", "in", 40000, "PAGO DOLAR TEF PAGOS INT.VISA"),
];
const pick = (...ids: string[]) =>
  EXAMPLE_ITEMS.filter((i) => ids.includes(i.movement.externalId));

test("synthetic regression: 9 movimientos → 3 transferencias, 3 create, 0 review", () => {
  const p = plan(EXAMPLE_ITEMS);
  assert.deepEqual(p.counts, {
    create: 3,
    link: 0,
    adopted: 0,
    transfer: 3,
    convert: 0,
    skipExisting: 0,
    skipPending: 0,
    skipInstallment: 0,
    review: 0,
  });
  const byOut = (n: number) => p.transfers.find((t) => t.out.amountMinor === n)!;
  assert.equal(byOut(300000).in.accountId, "bch-vi-clp");
  assert.equal(byOut(300000).in.amountMinor, 300000);
  assert.equal(byOut(45000).in.accountId, "bch-vp-clp");
  assert.equal(byOut(400000).in.accountId, "bch-vi-usd");
  assert.equal(byOut(400000).in.amountMinor, 40000);
  assert.equal(byOut(400000).occurredAt, "2025-09-02");
  const reasonOf = (id: string) =>
    p.actions.find((a) => a.kind === "transfer" && a.out.movement.externalId === id)!.reason;
  assert.ok(reasonOf("cc-3").includes("entre monedas, tasa 1.000 CLP/USD"));
  assert.ok(reasonOf("cc-1").includes("monto exacto"));
  assert.deepEqual(p.creates.map((c) => c.externalId).sort(), ["cc-4", "cc-5", "cc-6"]);
  assert.ok(p.creates.every((c) => c.type === "expense"));
  const rev = plan([...EXAMPLE_ITEMS].reverse());
  assert.deepEqual(
    rev.actions.map((a) => [a.kind, a.reason]),
    p.actions.map((a) => [a.kind, a.reason]),
  );
});

test("synthetic regression: sin los pares exactos, dos débiles del mismo nivel → review", () => {
  const p = plan(pick("cc-1", "cc-3", "vi-usd-1"));
  assert.deepEqual(kinds(p).sort(), ["review", "review", "review"]);
});

test("synthetic regression: fuerte único gana sobre débil", () => {
  const p = plan(pick("cc-1", "vi-clp-1", "vi-usd-1"));
  assert.equal(p.counts.review, 0);
  assert.equal(p.counts.transfer, 1);
  assert.equal(p.counts.create, 1);
  const t = p.actions.find((a) => a.kind === "transfer")!;
  assert.ok(t.kind === "transfer" && t.out.movement.externalId === "cc-1");
  assert.ok(t.reason.includes("monto exacto"));
  assert.equal(p.creates[0].externalId, "vi-usd-1");
});

test("synthetic regression: par no listado → create, no review", () => {
  const gb = exampleAcc("gb", "GBP", "credit_card", "GBP");
  const items = [
    { account: A, movement: mv({ description: "PAGO TARJETA X", direction: "out", amountMinor: BigInt(100000) }) },
    { account: gb, movement: mv({ description: "PAGO TEF", direction: "in", amountMinor: BigInt(10000) }) },
  ];
  assert.deepEqual(kinds(plan(items)), ["create", "create"]);
  assert.deepEqual(
    kinds(plan(items, { fx: buildFxBands({ "CLP/GBP": { min: 900, max: 1300 } }) })),
    ["transfer"],
  );
});

const bchExpense = (n: number, extra: Partial<ExistingTx> = {}) =>
  tx({
    id: `x-${n}`,
    accountId: "bch-cc",
    accountName: "Banco Chile",
    accountCurrency: "CLP",
    type: "expense",
    occurredAt: "2025-09-02",
    createdByBankSync: true,
    externalId: `cc-${n}`,
    note: "PAGO TARJETA",
    amountMinor: n,
    ...extra,
  });

test("D9 #45: entre corridas, la pata USD se convierte solo con la tasa en banda", () => {
  const p = plan(pick("vi-usd-1"), {
    windowTxs: [
      bchExpense(400000),
      bchExpense(1000),
      bchExpense(1200000),
      bchExpense(1400000),
      bchExpense(300000, { type: "transfer", transferDirection: "out" }),
      bchExpense(45000, { type: "transfer", transferDirection: "out" }),
    ],
  });
  assert.deepEqual(kinds(p), ["convert:transfer"]);
  assert.equal(p.conversions[0].existing.amountMinor, 400000);
  assert.ok(p.actions[0].reason.includes("entre monedas, tasa 1.000 CLP/USD"));
});

test("D9 #45: exacto único gana sobre débil; dos débiles → review", () => {
  const usdTx = bchExpense(30000, {
    id: "x-usd",
    accountId: "usd-x",
    accountName: "USD X",
    accountCurrency: "USD",
    externalId: "usd-1",
  });
  const a = plan(pick("vi-clp-1"), { windowTxs: [bchExpense(300000), usdTx] });
  assert.deepEqual(kinds(a), ["convert:transfer"]);
  assert.ok(a.actions[0].reason.includes("monto exacto"));
  const b = plan(pick("vi-usd-1"), { windowTxs: [bchExpense(300000), bchExpense(400000)] });
  assert.deepEqual(kinds(b), ["review"]);
});

// --- Wise ronda 2 (#47): envío puente Banco de Chile → Wise → Santander ---
const SANT = exampleAcc("sant-eur", "Santander EUR", "checking", "EUR");
// La llegada EUR es posterior a la salida CLP (cc-5/cc-6, 2025-09-02) (#10).
const SANT_IN = example(
  SANT,
  "TRANSFER:7000001:target",
  "2025-09-03",
  "in",
  100000,
  "TRANSFERENCIA WISE - 1.200.000 CLP",
);
const CLP_1200000 = { amountMinor: BigInt(1200000), currency: "CLP" };
const santIn = (counterAmount?: ExternalMovement["counterAmount"]) => ({
  account: SANT,
  movement: { ...SANT_IN.movement, ...(counterAmount ? { counterAmount } : {}) },
});
const SANT_IN_CA = santIn(CLP_1200000);

test("synthetic bridge: TRASPASO A:WISE CHILE SPA -1.200.000 CLP + Santander +1.000 EUR → transfer entre monedas", () => {
  const p = plan([...pick("cc-5"), SANT_IN]);
  assert.deepEqual(kinds(p), ["transfer"]);
  assert.ok(p.actions[0].reason.includes("entre monedas, tasa 1.200 CLP/EUR"));
});

test("synthetic bridge: entre corridas, la pata CLP creada por bank-sync se convierte", () => {
  const p = plan([SANT_IN], {
    windowTxs: [bchExpense(1200000, { note: "TRASPASO A:WISE CHILE SPA" })],
  });
  assert.deepEqual(kinds(p), ["convert:transfer"]);
});

test("synthetic bridge: sin counterAmount, TRASPASO A:TITULAR EJEMPLO (1.400 CLP/EUR) da ambigüedad; la banda acotada la resuelve", () => {
  const items = [...pick("cc-5", "cc-6"), SANT_IN];
  const p = plan(items);
  assert.ok(kinds(p).every((k) => k === "review"));
  const q = plan(items, { fx: buildFxBands({ "CLP/EUR": { min: 1000, max: 1300 } }) });
  assert.deepEqual(kinds(q).sort(), ["create", "transfer"]);
});

// --- BS-8 (#49): counterAmount ---
const CA_MOTIVE = "monto exacto entre monedas (informado por Wise)";
const reasonsOf = (p: ReturnType<typeof plan>) => p.actions.map((a) => [a.kind, a.reason]);

test("BS-8: counterAmount exacto gana sobre otra candidata en banda (lote)", () => {
  const items = [...pick("cc-5", "cc-6"), SANT_IN_CA];
  const p = plan(items, { providerLabel: "Wise" });
  assert.deepEqual(kinds(p).sort(), ["create", "transfer"]);
  assert.equal(p.counts.review, 0);
  const t = p.actions.find((a) => a.kind === "transfer");
  assert.ok(t && t.kind === "transfer");
  assert.equal(t.out.movement.externalId, "cc-5");
  assert.equal(t.in.movement.externalId, "TRANSFER:7000001:target");
  assert.ok(t.reason.includes(CA_MOTIVE));
  assert.ok(!t.reason.includes("tasa"));
  assert.equal(p.transfers[0].out.amountMinor, 1200000);
  assert.equal(p.transfers[0].in.amountMinor, 100000);
  assert.equal(p.creates[0].externalId, "cc-6");
  const q = plan([...items].reverse(), { providerLabel: "Wise" });
  assert.deepEqual(reasonsOf(q).sort(), reasonsOf(p).sort());
});

test("BS-8: sin providerLabel el detalle dice «informado por el proveedor»", () => {
  const p = plan([...pick("cc-5", "cc-6"), SANT_IN_CA]);
  const t = p.actions.find((a) => a.kind === "transfer");
  assert.ok(t && t.reason.includes("informado por el proveedor"));
});

test("BS-8: counterAmount en el movimiento de salida también cuenta", () => {
  const cc5 = pick("cc-5")[0];
  const out = {
    account: cc5.account,
    movement: { ...cc5.movement, counterAmount: { amountMinor: BigInt(100000), currency: "EUR" } },
  };
  const p = plan([out, ...pick("cc-6"), SANT_IN], { providerLabel: "Wise" });
  assert.deepEqual(kinds(p).sort(), ["create", "transfer"]);
  const t = p.actions.find((a) => a.kind === "transfer");
  assert.ok(t && t.kind === "transfer" && t.out.movement.externalId === "cc-5");
});

test("BS-8: counterAmount con 1 unidad de diferencia no es evidencia fuerte", () => {
  const p = plan([
    santIn({ amountMinor: BigInt(1899178), currency: "CLP" }),
    ...pick("cc-5", "cc-6"),
  ]);
  assert.ok(kinds(p).every((k) => k === "review"));
});

test("BS-8: counterAmount inválido se ignora sin romper", () => {
  const cases = [
    { amountMinor: BigInt(0), currency: "CLP" },
    { amountMinor: BigInt(-1200000), currency: "CLP" },
    { amountMinor: BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1), currency: "CLP" },
    { amountMinor: BigInt(1200000), currency: "clp" },
    { amountMinor: BigInt(1200000), currency: "EUR" },
  ];
  for (const c of cases) {
    const p = plan([santIn(c), ...pick("cc-5", "cc-6")]);
    assert.ok(kinds(p).every((k) => k === "review"), JSON.stringify(c, (_, v) => (typeof v === "bigint" ? String(v) : v)));
  }
});

test("BS-8: dos salidas con el mismo monto exacto → review (1 a 1)", () => {
  const cc9 = example(BCH, "cc-9", "2025-09-01", "out", 1200000, "TRASPASO A:WISE CHILE SPA");
  const p = plan([...pick("cc-5"), cc9, SANT_IN_CA]);
  assert.deepEqual(kinds(p), ["review", "review", "review"]);
});

test("BS-8: sin glosa de transferencia en la contraparte no se empareja", () => {
  const ccx = example(BCH, "cc-x", "2025-09-02", "out", 1200000, "COMPRA SUPERMERCADO");
  const p = plan([ccx, SANT_IN_CA]);
  assert.deepEqual(kinds(p), ["create", "create"]);
});

test("BS-8 D9: la pata CLP guardada se convierte por counterAmount aunque otra caiga en la banda", () => {
  const windowTxs = [
    bchExpense(1200000, { note: "TRASPASO A:WISE CHILE SPA" }),
    bchExpense(1400000, { note: "TRASPASO A:TITULAR EJEMPLO" }),
  ];
  assert.deepEqual(kinds(plan([SANT_IN], { windowTxs })), ["review"]);
  const p = plan([SANT_IN_CA], { windowTxs, providerLabel: "Wise" });
  assert.deepEqual(kinds(p), ["convert:transfer"]);
  assert.equal(p.conversions[0].existing.amountMinor, 1200000);
  assert.equal(p.conversions[0].newLeg.amountMinor, 100000);
  assert.equal(p.conversions[0].newDirection, "in");
  assert.ok(p.actions[0].reason.includes(CA_MOTIVE));
});

test("BS-8 D9: pata guardada manual con counterAmount exacto → review (no se modifica)", () => {
  const p = plan([SANT_IN_CA], {
    windowTxs: [
      bchExpense(1200000, { note: "TRASPASO A:WISE CHILE SPA", createdByBankSync: false }),
    ],
  });
  assert.deepEqual(kinds(p), ["review"]);
  assert.ok(p.actions[0].reason.includes("que no creó bank-sync"));
});

test("BS-8 D9: nota sin glosa no se convierte por counterAmount", () => {
  const p = plan([SANT_IN_CA], { windowTxs: [bchExpense(1200000, { note: "COMPRA" })] });
  assert.deepEqual(kinds(p), ["create"]);
});

test("BS-11: reviewReason manda a review con el motivo", () => {
  const p = plan([{ account: A, movement: mv({ reviewReason: "Sin detalle de Wise: x" }) }]);
  assert.deepEqual(kinds(p), ["review"]);
  const a = p.actions[0];
  assert.equal(a.kind === "review" ? a.reason : null, "Sin detalle de Wise: x");
});

test("BS-11: reviewReason no gana sobre skip:existing", () => {
  const movement = mv({ reviewReason: "Sin detalle de Wise: x" });
  const p = plan([{ account: A, movement }], {
    existingExternalKeys: new Set([`${A.accountId}|${movement.externalId}`]),
  });
  assert.deepEqual(kinds(p), ["skip:existing"]);
});

test("BS-11: reviewReason vacío se ignora", () => {
  const p = plan([{ account: A, movement: mv({ reviewReason: "  " }) }]);
  assert.deepEqual(kinds(p), ["create"]);
});

// ---- Paso 4b: adopción entre proveedores (#53) ----
const SAN: LinkedAccount = {
  ...acc("S", "EUR", "Santander EUR"),
  externalRef: "santander-es:cc:4242",
  external: { ref: "santander-es:cc:4242", name: "Santander", kind: "checking", currency: "EUR" },
};
const REC: LinkedAccount = {
  ...acc("S", "EUR", "Santander EUR"),
  externalRef: "wise:recipient:4242:EUR",
  external: { ref: "wise:recipient:4242:EUR", name: "Destinatario", kind: "checking", currency: "EUR" },
};
const wiseLeg = (over: Partial<ExistingTx> = {}) =>
  tx({
    accountId: "S",
    accountName: "Santander EUR",
    accountCurrency: "EUR",
    type: "transfer",
    transferDirection: "in",
    amountMinor: 180000,
    occurredAt: "2025-08-29",
    externalId: "w1:target",
    source: "bank-sync:wise",
    createdByBankSync: true,
    ...over,
  });
const sanItem = (over: Partial<ExternalMovement> = {}) => ({
  account: SAN,
  movement: mv({
    externalId: "san1",
    date: "2025-08-30",
    amountMinor: BigInt(180000),
    direction: "in",
    description: "TRANSFERENCIA INMEDIATA DE WISE EUROPE SA, CONCEPTO X",
    ...over,
  }),
});
const sanTx = (over: Partial<ExistingTx> = {}) =>
  tx({
    accountId: "S",
    accountName: "Santander EUR",
    accountCurrency: "EUR",
    type: "income",
    amountMinor: 180000,
    occurredAt: "2025-08-30",
    externalId: "san1",
    source: "bank-sync:santander-es",
    createdByBankSync: true,
    ...over,
  });
const wiseItem = (over: Partial<ExternalMovement> = {}) => ({
  account: REC,
  movement: mv({
    externalId: "w1:target",
    date: "2025-08-29",
    amountMinor: BigInt(180000),
    direction: "in",
    description: "ENVIO WISE",
    counterAmount: { amountMinor: BigInt(2160000), currency: "CLP" },
    ...over,
  }),
});
const adoptedKinds = (p: ReturnType<typeof plan>) => p.actions.map((a) => a.kind);

test("4b orden A: Santander adopta la pata :target de Wise, sin escribir (idempotente)", () => {
  const input = { windowTxs: [wiseLeg()], providerId: "santander-es" as const };
  for (let run = 0; run < 2; run++) {
    const p = plan([sanItem()], input);
    assert.deepEqual(adoptedKinds(p), ["link:existing"]);
    const a = p.actions[0];
    assert.ok(a.kind === "link:existing" && a.adopted === true);
    assert.equal(p.links.length, 0);
    assert.equal(p.creates.length, 0);
    assert.equal(p.transfers.length, 0);
    assert.equal(p.counts.adopted, 1);
    assert.equal(p.counts.link, 0);
  }
});

test("4b orden B: Wise adopta lo que guardó el banco", () => {
  const p = plan([wiseItem()], { windowTxs: [sanTx()], providerId: "wise" });
  assert.deepEqual(adoptedKinds(p), ["link:existing"]);
  assert.equal(p.creates.length, 0);
  assert.equal(p.conversions.length, 0);
  assert.equal(p.counts.adopted, 1);
});

test("4b orden B: la entrada del banco ya es pata in de transferencia → skip:existing (#113)", () => {
  const p = plan([wiseItem()], {
    windowTxs: [sanTx({ type: "transfer", transferDirection: "in" })],
    providerId: "wise",
  });
  assert.deepEqual(adoptedKinds(p), ["skip:existing"]);
  assert.equal(p.counts.skipExisting, 1);
  assert.equal(p.counts.adopted, 0);
  assert.equal(p.creates.length, 0);
  assert.equal(p.links.length, 0);
  assert.equal(p.conversions.length, 0);
  const a = p.actions[0];
  assert.ok(a.kind === "skip:existing" && a.reason.includes("pata de entrada de la transferencia"));
});

test("4b orden B: llegada sin origen (source null) con external_id también se adopta (#113)", () => {
  const p = plan([wiseItem()], {
    windowTxs: [sanTx({ source: null, createdByBankSync: false })],
    providerId: "wise",
  });
  assert.deepEqual(adoptedKinds(p), ["link:existing"]);
  const a = p.actions[0];
  assert.ok(a.kind === "link:existing" && a.adopted === true);
});

test("4b rerun de Wise en orden A: skip:existing", () => {
  const p = plan([wiseItem()], {
    windowTxs: [wiseLeg()],
    existingExternalKeys: new Set(["S|w1:target"]),
    providerId: "wise",
  });
  assert.deepEqual(adoptedKinds(p), ["skip:existing"]);
});

test("4b negativos → create", () => {
  const cases: { name: string; items: ReturnType<typeof sanItem>[]; over: Partial<PlanInput> }[] = [
    { name: "sin sufijo :target", items: [sanItem()], over: { windowTxs: [wiseLeg({ externalId: "w1" })], providerId: "santander-es" } },
    { name: "monto difiere 1 centavo", items: [sanItem({ amountMinor: BigInt(180001) })], over: { windowTxs: [wiseLeg()], providerId: "santander-es" } },
    { name: "fecha a 4 días", items: [sanItem({ date: "2025-09-02" })], over: { windowTxs: [wiseLeg()], providerId: "santander-es" } },
    { name: "item out", items: [sanItem({ direction: "out" })], over: { windowTxs: [wiseLeg({ type: "expense", transferDirection: null })], providerId: "santander-es" } },
    { name: "sin providerId", items: [sanItem()], over: { windowTxs: [wiseLeg()] } },
    { name: "mismo proveedor", items: [sanItem()], over: { windowTxs: [wiseLeg({ source: "bank-sync:santander-es" })], providerId: "santander-es" } },
  ];
  for (const c of cases) {
    const p = plan(c.items, c.over);
    assert.deepEqual(adoptedKinds(p), ["create"], c.name);
    assert.equal(p.counts.adopted, 0, c.name);
  }
  // Orden B: cuenta Wise que no es destinatario, y tx manual.
  const notRec = { account: { ...REC, externalRef: "wise:balance:EUR" }, movement: wiseItem().movement };
  assert.deepEqual(adoptedKinds(plan([notRec], { windowTxs: [sanTx()], providerId: "wise" })), ["create"]);
});

test("4b ambigüedad → review", () => {
  const two = plan([sanItem()], {
    windowTxs: [wiseLeg(), wiseLeg({ externalId: "w2:target", occurredAt: "2025-08-31" })],
    providerId: "santander-es",
  });
  assert.deepEqual(adoptedKinds(two), ["review"]);
  const items = [sanItem(), sanItem({ externalId: "san2", date: "2025-08-31" })];
  const shared = plan(items, { windowTxs: [wiseLeg()], providerId: "santander-es" });
  assert.deepEqual(adoptedKinds(shared), ["review", "review"]);
  assert.equal(shared.counts.adopted, 0);
});

test("isBridgeAdoption exige providerId", () => {
  assert.equal(isBridgeAdoption(undefined, { ...sanItem(), amountMinor: 180000 }, wiseLeg()), false);
});

// #89: "Convertir en transferencia" (modo crear la otra pata) deja una pata `transfer in` sin external_id.
const app89Wallet = acc("W", "EUR", "Billetera EUR");
const app89Leg = () =>
  tx({
    accountId: "W",
    accountName: "Billetera EUR",
    accountCurrency: "EUR",
    type: "transfer",
    transferDirection: "in",
    amountMinor: 60000,
    occurredAt: "2025-08-18",
    externalId: null,
  });
const app89BankOut = () =>
  tx({
    accountId: "S",
    accountName: "Banco EUR",
    accountCurrency: "EUR",
    type: "transfer",
    transferDirection: "out",
    amountMinor: 60000,
    occurredAt: "2025-08-18",
    externalId: "ses:inventado",
    source: "import:santander-es",
  });
const app89Topup = (date: string) =>
  mv({
    externalId: "app89Topup-1",
    date,
    direction: "in",
    amountMinor: BigInt(60000),
    description: "CARGA DE SALDO WISE A EUR",
  });

test("#89: la pata creada en la app (transfer in sin external_id) se enlaza con la carga entrante a 2 días; la segunda corrida la omite", () => {
  const leg = app89Leg();
  const out = app89BankOut();
  const p1 = plan([{ account: app89Wallet, movement: app89Topup("2025-08-20") }], {
    windowTxs: [leg, out],
    providerId: "wise",
    providerLabel: "Wise",
  });
  assert.deepEqual(kinds(p1), ["link:existing"]);
  assert.deepEqual(p1.links[0], {
    transactionId: leg.id,
    accountId: "W",
    amountMinor: 60000,
    externalId: "app89Topup-1",
  });
  assert.equal(p1.counts.link, 1);

  const p2 = plan([{ account: app89Wallet, movement: app89Topup("2025-08-20") }], {
    existingExternalKeys: new Set(["W|app89Topup-1"]),
    windowTxs: [{ ...leg, externalId: "app89Topup-1", source: "bank-sync:wise" }, out],
    providerId: "wise",
    providerLabel: "Wise",
  });
  assert.deepEqual(kinds(p2), ["skip:existing"]);
  assert.equal(p2.creates.length, 0);
});

test("#89: a más de 3 días la pata creada no se enlaza (por eso la fecha es editable)", () => {
  const p = plan([{ account: app89Wallet, movement: app89Topup("2025-08-22") }], {
    windowTxs: [app89Leg(), app89BankOut()],
    providerId: "wise",
    providerLabel: "Wise",
  });
  assert.deepEqual(kinds(p), ["create"]);
});

test("#89: una pata convertida en la app nunca entra a D9", () => {
  const p = plan(
    [{ account: B, movement: mv({ direction: "in", date: "2025-08-21", amountMinor: BigInt(10000), description: "TRASPASO DE CUENTA A" }) }],
    {
      windowTxs: [
        tx({
          accountId: "A",
          type: "transfer",
          transferDirection: "out",
          externalId: "x",
          source: "bank-sync:bancochile",
          createdByBankSync: true,
        }),
      ],
    },
  );
  assert.deepEqual(kinds(p), ["create"]);
  assert.equal(p.conversions.length, 0);
});

// ---- #113: envío de Wise a cuenta propia con la llegada ya guardada ----
const W113_EUR = 60000; // 600,00 EUR
const W113_CLP = 640000; // pagado en Banco de Chile
const w113Item = (over: Partial<ExternalMovement> = {}) => ({
  account: REC,
  movement: mv({
    externalId: "w113:target",
    date: "2025-09-03",
    amountMinor: BigInt(W113_EUR),
    direction: "in",
    description: "TRANSFERENCIA WISE - 640.000 CLP - COMISION WISE 6.000 CLP",
    counterAmount: { amountMinor: BigInt(W113_CLP), currency: "CLP" },
    ...over,
  }),
});
// Llegada importada del .xls de Santander (no la creó bank-sync).
const xls113 = (over: Partial<ExistingTx> = {}) =>
  tx({
    accountId: "S",
    accountName: "Santander EUR",
    accountCurrency: "EUR",
    type: "income",
    amountMinor: W113_EUR,
    occurredAt: "2025-09-02",
    externalId: "ses:inventado113",
    source: "import:santander-es",
    createdByBankSync: false,
    note: "TRANSFERENCIA INMEDIATA DE WISE EUROPE SA",
    ...over,
  });
// Traspaso de Banco de Chile a Wise, creado por bank-sync (suelto: gasto).
const bch113 = (over: Partial<ExistingTx> = {}) =>
  tx({
    accountId: "BCH",
    accountName: "Banco de Chile",
    accountCurrency: "CLP",
    type: "expense",
    amountMinor: W113_CLP,
    occurredAt: "2025-09-02",
    externalId: "bch:inventado113",
    source: "bank-sync:bancochile",
    createdByBankSync: true,
    note: "TRASPASO A:WISE CHILE SPA",
    ...over,
  });
const wise113 = { providerId: "wise" as const, providerLabel: "Wise" };

test("#113 .xls primero y Wise después: el ingreso suelto se adopta (no crea ni convierte)", () => {
  const arrival = xls113();
  const p = plan([w113Item()], { ...wise113, windowTxs: [arrival, bch113()] });
  assert.deepEqual(kinds(p), ["link:existing"]);
  const a = p.actions[0];
  assert.ok(a.kind === "link:existing" && a.adopted === true && a.existing.id === arrival.id);
  assert.equal(p.creates.length, 0);
  assert.equal(p.links.length, 0);
  assert.equal(p.conversions.length, 0);
  assert.equal(p.transfers.length, 0);
  assert.equal(p.counts.adopted, 1);
  assert.equal(p.counts.create, 0);
});

test("#113 llegada ya pareada como transferencia (Banco de Chile → Santander desde el .xls): skip:existing, idempotente", () => {
  const windowTxs = [
    xls113({ type: "transfer", transferDirection: "in", note: "TRASPASO A:WISE CHILE SPA" }),
    bch113({ type: "transfer", transferDirection: "out" }),
  ];
  for (let run = 0; run < 2; run++) {
    const p = plan([w113Item()], { ...wise113, windowTxs });
    assert.deepEqual(kinds(p), ["skip:existing"]);
    assert.equal(p.counts.skipExisting, 1);
    assert.equal(p.counts.adopted, 0);
    assert.equal(p.creates.length, 0);
    assert.equal(p.links.length, 0);
    assert.equal(p.conversions.length, 0);
    assert.equal(p.transfers.length, 0);
    const a = p.actions[0];
    assert.ok(a.kind === "skip:existing");
    assert.match(a.reason, /pata de entrada de la transferencia del 02-09-2025/);
    assert.match(a.reason, /Santander España \(archivo\)/);
  }
});

test("#113 Wise primero y .xls después: Santander adopta el ingreso :target de Wise", () => {
  const p = plan(
    [
      {
        account: SAN,
        movement: mv({
          externalId: "ses:inventado113",
          date: "2025-09-02",
          amountMinor: BigInt(W113_EUR),
          direction: "in",
          description: "TRANSFERENCIA INMEDIATA DE WISE EUROPE SA",
        }),
      },
    ],
    {
      providerId: "santander-es",
      windowTxs: [
        tx({
          accountId: "S",
          accountName: "Santander EUR",
          accountCurrency: "EUR",
          type: "income",
          amountMinor: W113_EUR,
          occurredAt: "2025-09-03",
          externalId: "w113:target",
          source: "bank-sync:wise",
          createdByBankSync: true,
          note: "TRANSFERENCIA WISE - 640.000 CLP - COMISION WISE 6.000 CLP",
        }),
        bch113(),
      ],
    },
  );
  assert.deepEqual(kinds(p), ["link:existing"]);
  const a = p.actions[0];
  assert.ok(a.kind === "link:existing" && a.adopted === true);
  assert.equal(p.creates.length, 0);
  assert.equal(p.conversions.length, 0);
});

test("#113 sin llegada previa: Wise crea el ingreso; con el traspaso de Banco de Chile suelto, lo convierte", () => {
  const a = plan([w113Item()], { ...wise113, windowTxs: [] });
  assert.deepEqual(kinds(a), ["create"]);
  assert.equal(a.creates[0].accountId, "S");
  assert.equal(a.creates[0].type, "income");
  assert.equal(a.creates[0].externalId, "w113:target");
  assert.equal(a.creates[0].amountMinor, W113_EUR);
  const b = plan([w113Item()], { ...wise113, windowTxs: [bch113()] });
  assert.deepEqual(kinds(b), ["convert:transfer"]);
});

test("#113 negativos: otro envío de Wise, 1 centavo de diferencia o 4 días → no adopta", () => {
  const cases = [
    [xls113({ source: "bank-sync:wise", externalId: "w999:target" })],
    [xls113({ amountMinor: W113_EUR + 1 })],
    [xls113({ occurredAt: "2025-08-30" })],
  ];
  for (const windowTxs of cases) {
    const p = plan([w113Item()], { ...wise113, windowTxs });
    assert.deepEqual(kinds(p), ["create"]);
    assert.equal(p.counts.adopted, 0);
  }
});

test("#113 ambigüedad: dos llegadas equivalentes → review", () => {
  const p = plan([w113Item()], {
    ...wise113,
    windowTxs: [xls113(), xls113({ externalId: "ses:otro113", occurredAt: "2025-09-04" })],
  });
  assert.deepEqual(kinds(p), ["review"]);
  assert.equal(p.creates.length, 0);
});

// ---- Paso 3c: ya importado por otra vía del mismo banco (siblingSources) ----
const SIB = ["import:santander-es"];
function xls(over: Partial<ExistingTx> = {}): ExistingTx {
  return tx({ source: "import:santander-es", externalId: `ses:${seq}`, note: "COMPRA CAFE LUNA", ...over });
}
function sibPlan(
  items: { account: LinkedAccount; movement: ExternalMovement }[],
  windowTxs: ExistingTx[],
  over: Partial<PlanInput> = {},
) {
  return plan(items, { siblingSources: SIB, windowTxs, ...over });
}

test("3c: glosa igual y misma fecha del .xls → skip:existing por glosa, sin crear", () => {
  const p = sibPlan([{ account: A, movement: mv({ description: "Compra Café Luna" }) }], [xls()]);
  assert.deepEqual(kinds(p), ["skip:existing"]);
  const a = p.actions[0];
  assert.ok(a.kind === "skip:existing");
  assert.equal(a.sibling?.by, "glosa");
  assert.equal(a.sibling?.source, "import:santander-es");
  assert.equal(p.counts.create, 0);
  assert.equal(p.counts.skipExisting, 1);
});

test("3c: 2 días de diferencia calza; 4 días no", () => {
  const m = () => [{ account: A, movement: mv({ description: "COMPRA CAFE LUNA" }) }];
  assert.deepEqual(kinds(sibPlan(m(), [xls({ occurredAt: "2025-08-22" })])), ["skip:existing"]);
  assert.deepEqual(kinds(sibPlan(m(), [xls({ occurredAt: "2025-08-24" })])), ["create"]);
});

test("3c: glosa distinta dentro del rango calza por monto; fuera del rango no", () => {
  const m = () => [{ account: A, movement: mv({ description: "OTRA GLOSA" }) }];
  const p = sibPlan(m(), [xls()]);
  const a = p.actions[0];
  assert.ok(a.kind === "skip:existing");
  assert.equal(a.sibling?.by, "monto");
  assert.ok(a.reason.includes("glosa distinta"));
  const p2 = plan(
    [{ account: A, movement: mv({ description: "OTRA GLOSA", date: "2025-08-02" }) }],
    { siblingSources: SIB, windowTxs: [xls({ occurredAt: "2025-07-30" })] },
  );
  assert.deepEqual(kinds(p2), ["create"]);
});

test("3c: sin siblingSources, o con origen que no es hermano, crea", () => {
  const items = [{ account: A, movement: mv({ description: "COMPRA CAFE LUNA" }) }];
  assert.deepEqual(kinds(plan(items, { windowTxs: [xls()] })), ["create"]);
  assert.deepEqual(kinds(sibPlan(items, [xls({ source: "bank-sync:wise" })])), ["create"]);
  assert.deepEqual(kinds(sibPlan(items, [xls({ source: null })])), ["create"]);
});

test("3c: asigna 1 a 1 día con día; tres del banco contra dos del .xls → 2 skip + 1 create", () => {
  const d = (date: string) => ({ account: A, movement: mv({ description: "COMPRA CAFE LUNA", date }) });
  const p = sibPlan(
    [d("2025-08-20"), d("2025-08-21")],
    [xls({ occurredAt: "2025-08-20", id: "x1" }), xls({ occurredAt: "2025-08-21", id: "x2" })],
  );
  assert.deepEqual(kinds(p), ["skip:existing", "skip:existing"]);
  const p2 = sibPlan(
    [d("2025-08-20"), d("2025-08-21"), d("2025-08-22")],
    [xls({ occurredAt: "2025-08-20", id: "y1" }), xls({ occurredAt: "2025-08-21", id: "y2" })],
  );
  assert.deepEqual(kinds(p2).sort(), ["create", "skip:existing", "skip:existing"]);
  const created = p2.actions.find((a) => a.kind === "create");
  assert.equal(created?.item.movement.date, "2025-08-22");
});

test("3c: dirección incompatible no calza", () => {
  const p = sibPlan(
    [{ account: A, movement: mv({ description: "COMPRA CAFE LUNA", direction: "in" }) }],
    [xls()],
  );
  assert.deepEqual(kinds(p), ["create"]);
});

// --- #10: ventana direccional, desempate y traspaso propio ---
const CLP1 = exampleAcc("clp1", "Banco CLP", "checking", "CLP");
const EUR1 = exampleAcc("eur1", "Banco EUR", "checking", "EUR");
const OUT_DESC = "TRASPASO A:TITULAR FICTICIO";
const IN_DESC = "TRANSFERENCIA INMEDIATA DE TITULAR FICTICIO, CONCEPTO AHORRO";
const clpOut = (id: string, date: string, amount = 1100000) =>
  example(CLP1, id, date, "out", amount, OUT_DESC);
const eurIn = (id: string, date: string, amount = 100000, extra: Partial<ExternalMovement> = {}) => ({
  account: EUR1,
  movement: mv({
    externalId: id,
    date,
    direction: "in",
    amountMinor: BigInt(amount),
    description: IN_DESC,
    ...extra,
  }),
});
const clpTx = (id: string, date: string, extra: Partial<ExistingTx> = {}) =>
  tx({
    id,
    accountId: "clp1",
    accountName: "Banco CLP",
    accountCurrency: "CLP",
    type: "expense",
    occurredAt: date,
    createdByBankSync: true,
    externalId: id,
    note: OUT_DESC,
    amountMinor: 1100000,
    ...extra,
  });
const pairsOf = (p: ReturnType<typeof plan>) =>
  p.actions
    .filter((a) => a.kind === "transfer")
    .map((a) => (a.kind === "transfer" ? `${a.out.movement.externalId}>${a.in.movement.externalId}` : ""));
const convsOf = (p: ReturnType<typeof plan>) =>
  p.conversions.map((c) => `${c.existing.transactionId}>${c.newLeg.externalId}`).sort();

test("#10 helpers: fxLag, fxWindowOk (bordes y tarjeta), fxDateRank y windowTxsRange", () => {
  assert.equal(fxLag("2025-08-15", "2025-08-20"), 5);
  assert.equal(fxLag("2025-08-20", "2025-08-19"), -1);
  assert.equal(fxWindowOk("2025-08-13", "2025-08-20", false), true); // 7 días antes
  assert.equal(fxWindowOk("2025-08-12", "2025-08-20", false), false); // 8 días antes
  assert.equal(fxWindowOk("2025-08-21", "2025-08-20", false), true); // 1 día después
  assert.equal(fxWindowOk("2025-08-22", "2025-08-20", false), false); // 2 días después
  assert.equal(fxWindowOk("2025-08-23", "2025-08-20", true), true); // tarjeta ±3
  assert.equal(fxWindowOk("2025-08-24", "2025-08-20", true), false);
  assert.equal(fxWindowOk("2025-08-16", "2025-08-20", true), false);
  assert.equal(fxDateRank("2025-08-20", "2025-08-20"), 0);
  assert.ok(fxDateRank("2025-08-19", "2025-08-20") < fxDateRank("2025-08-21", "2025-08-20"));
  assert.deepEqual(windowTxsRange({ from: "2025-08-10", to: "2025-08-20" }), {
    from: "2025-08-03",
    to: "2025-08-27",
  });
});

test("#10 caso 1: ingreso EUR con la salida CLP 5 días antes", () => {
  const p = plan([clpOut("o1", "2025-08-15"), eurIn("i1", "2025-08-20")]);
  assert.deepEqual(kinds(p), ["transfer"]);
  const q = plan([eurIn("i1", "2025-08-20")], { windowTxs: [clpTx("x-o1", "2025-08-15")] });
  assert.deepEqual(kinds(q), ["convert:transfer"]);
  const far = plan([clpOut("o1", "2025-08-12"), eurIn("i1", "2025-08-20")]);
  assert.deepEqual(kinds(far), ["create", "create"]);
});

test("#10 caso 2: dos ingresos y una salida posterior no se disputan", () => {
  const ins = [eurIn("i1", "2025-08-10"), eurIn("i2", "2025-08-12")];
  const a = plan([...ins, clpOut("o1", "2025-08-14")]);
  assert.deepEqual(kinds(a), ["create", "create", "create"]);
  const b = plan(ins, { windowTxs: [clpTx("x-o1", "2025-08-14")] });
  assert.deepEqual(kinds(b), ["create", "create"]);
  assert.equal(b.counts.review, 0);
});

test("#10 caso 3: dos ingresos y dos salidas se emparejan por fecha", () => {
  const outs = [clpOut("o1", "2025-08-08"), clpOut("o2", "2025-08-13")];
  const ins = [eurIn("i1", "2025-08-10"), eurIn("i2", "2025-08-15")];
  const a = plan([...outs, ...ins]);
  assert.deepEqual(pairsOf(a).sort(), ["o1>i1", "o2>i2"]);
  assert.equal(a.counts.review, 0);
  assert.deepEqual(pairsOf(plan([...outs, ...ins].reverse())).sort(), ["o1>i1", "o2>i2"]);
  const win = [clpTx("x-o1", "2025-08-08"), clpTx("x-o2", "2025-08-13")];
  const b = plan(ins, { windowTxs: win });
  assert.deepEqual(convsOf(b), ["x-o1>i1", "x-o2>i2"]);
  assert.deepEqual(convsOf(plan([...ins].reverse(), { windowTxs: [...win].reverse() })), [
    "x-o1>i1",
    "x-o2>i2",
  ]);
});

test("#10 caso 4: empate real y desempate por la mediana del historial", () => {
  const ins = [eurIn("i1", "2025-08-10", 100000), eurIn("i2", "2025-08-10", 98000)];
  const history = [{ lo: "CLP", hi: "EUR", median: 1100, count: 5 }];
  const lote = [clpOut("o1", "2025-08-10"), ...ins];
  assert.deepEqual(
    kinds(plan(lote)),
    ["review", "review", "review"],
  );
  const a = plan(lote, { fxHistory: history });
  assert.deepEqual(pairsOf(a), ["o1>i1"]);
  assert.equal(a.counts.review, 0);
  assert.equal(a.counts.create, 1);
  const win = [clpTx("x-o1", "2025-08-10")];
  const b = plan(ins, { windowTxs: win });
  assert.deepEqual(
    b.actions.map((x) => (x.kind === "review" ? x.code : x.kind)),
    ["counterpart_contested", "counterpart_contested"],
  );
  const c = plan(ins, { windowTxs: win, fxHistory: history });
  assert.deepEqual(convsOf(c), ["x-o1>i1"]);
  assert.equal(c.counts.create, 1);
  assert.equal(c.counts.review, 0);
});

test("#10 caso 5: la banda del historial descarta tasas lejanas (≥ 3 observaciones)", () => {
  const items = [clpOut("o1", "2025-08-10", 1400000), eurIn("i1", "2025-08-10")];
  assert.deepEqual(kinds(plan(items)), ["transfer"]);
  const hist = (count: number) => [{ lo: "CLP", hi: "EUR", median: 1100, count }];
  assert.deepEqual(kinds(plan(items, { fxHistory: hist(3) })), ["create", "create"]);
  assert.deepEqual(kinds(plan(items, { fxHistory: hist(2) })), ["transfer"]);
});

test("#10 caso 6: traspaso propio sin contraparte → review; con contraparte o sin marca", () => {
  const own = eurIn("i1", "2025-08-20", 100000, { ownTransfer: true });
  const a = plan([own]);
  assert.deepEqual(kinds(a), ["review"]);
  const r = a.actions[0];
  assert.ok(r.kind === "review" && r.code === "own_transfer_unmatched");
  assert.ok(r.reason.includes("Traspaso entre tus cuentas"));
  assert.equal(a.creates.length, 0);
  const b = plan([own], { windowTxs: [clpTx("x-o1", "2025-08-14")] });
  assert.deepEqual(kinds(b), ["convert:transfer"]);

  const wiseIn = eurIn("i2", "2025-08-20", 100000, {
    description: "TRANSFERENCIA INMEDIATA DE WISE EUROPE SA, CONCEPTO X",
  });
  const withMark = plan(
    [{ ...wiseIn, movement: { ...wiseIn.movement, ownTransfer: true } }],
    { providerId: "santander-es" },
  );
  assert.ok(withMark.actions[0].reason.includes("pnpm bank-sync wise"));
  const noMark = plan([wiseIn], { providerId: "santander-es" });
  assert.deepEqual(kinds(noMark), ["create"]);
  assert.ok(noMark.actions[0].reason.includes("pnpm bank-sync wise"));
  const fromWise = plan([wiseIn], { providerId: "wise" });
  assert.ok(!fromWise.actions[0].reason.includes("pnpm bank-sync wise"));
});

test("#10 caso 7: regresiones (counterAmount hacia atrás, tarjeta de crédito, misma moneda)", () => {
  // (a) counterAmount: la llegada 3 días antes de la salida sigue siendo transferencia.
  const out = {
    account: CLP1,
    movement: mv({
      externalId: "o1",
      date: "2025-08-15",
      direction: "out",
      amountMinor: BigInt(1100000),
      description: OUT_DESC,
      counterAmount: { amountMinor: BigInt(100000), currency: "EUR" },
    }),
  };
  const a = plan([out, eurIn("i1", "2025-08-12")], { providerLabel: "Wise" });
  assert.deepEqual(kinds(a), ["transfer"]);

  // (b) tarjeta de crédito: ±3 simétrico entre corridas.
  const pay = example(BCH, "pay-1", "2025-09-02", "out", 400000, "PAGO TARJETA DE CREDITO");
  const usdTx = (extra: Partial<ExistingTx> = {}) =>
    tx({
      id: "x-usd",
      accountId: "bch-vi-usd",
      accountName: "Visa Infinite USD",
      accountCurrency: "USD",
      type: "income",
      occurredAt: "2025-08-30",
      createdByBankSync: true,
      externalId: "vi-usd-1",
      note: "PAGO DOLAR TEF PAGOS INT.VISA",
      amountMinor: 40000,
      ...extra,
    });
  assert.deepEqual(kinds(plan([pay], { windowTxs: [usdTx({ accountType: "credit_card" })] })), [
    "convert:transfer",
  ]);
  assert.deepEqual(kinds(plan([pay], { windowTxs: [usdTx()] })), ["create"]);

  // (c) misma moneda: ±3 simétrico (la salida 2 días después de la llegada).
  const sameOut = example(CLP1, "s-out", "2025-08-22", "out", 50000, "TRANSFERENCIA A CUENTA");
  const sameIn = example(BCH, "s-in", "2025-08-20", "in", 50000, "TRANSFERENCIA DE CUENTA");
  assert.deepEqual(kinds(plan([sameOut, sameIn])), ["transfer"]);
});

// ---- Paso 3s: misma fuente con otro id (sameSource, multiconjunto) ----
const SS = "bank-sync:santander-es";
function own(over: Partial<ExistingTx> = {}): ExistingTx {
  return tx({
    source: SS,
    externalId: `old-${seq}`,
    note: "COMPRA CAFE LUNA",
    createdByBankSync: true,
    ...over,
  });
}
const cafe = (externalId: string, over: Partial<ExternalMovement> = {}) => ({
  account: A,
  movement: mv({ externalId, description: "COMPRA CAFE LUNA", ...over }),
});
const keys = (...ids: string[]) => new Set(ids.map((id) => `A|${id}`));

test("3s: ids distintos entre corridas → 0 nuevos", () => {
  const p = plan([cafe("san2:k0")], { sameSource: SS, windowTxs: [own({ externalId: "tx-old-a" })] });
  assert.deepEqual(kinds(p), ["skip:existing"]);
  assert.equal(p.counts.create, 0);
});

test("3s: dos idénticos el mismo día → 2 nuevos la primera vez, 0 la segunda", () => {
  const items = () => [cafe("san2:k0"), cafe("san2:k1")];
  assert.equal(plan(items(), { sameSource: SS }).counts.create, 2);
  const stable = plan(items(), {
    sameSource: SS,
    existingExternalKeys: keys("san2:k0", "san2:k1"),
    windowTxs: [own({ externalId: "san2:k0", id: "r0" }), own({ externalId: "san2:k1", id: "r1" })],
  });
  assert.equal(stable.counts.create, 0);
  assert.equal(stable.counts.skipExisting, 2);
  const old = plan(items(), {
    sameSource: SS,
    windowTxs: [own({ externalId: "tx-old-a" }), own({ externalId: "tx-old-b" })],
  });
  assert.equal(old.counts.create, 0);
  assert.equal(old.counts.skipExisting, 2);
});

test("3s: un tercer idéntico que aparece después → 1 nuevo", () => {
  const items = () => [cafe("san2:k0"), cafe("san2:k1"), cafe("san2:k2")];
  const stable = plan(items(), {
    sameSource: SS,
    existingExternalKeys: keys("san2:k0", "san2:k1"),
    windowTxs: [own({ externalId: "san2:k0", id: "r0" }), own({ externalId: "san2:k1", id: "r1" })],
  });
  assert.equal(stable.counts.create, 1);
  assert.equal(stable.creates[0].externalId, "san2:k2");
  const old = plan(items(), {
    sameSource: SS,
    windowTxs: [own({ externalId: "tx-old-a" }), own({ externalId: "tx-old-b" })],
  });
  assert.equal(old.counts.create, 1);
  assert.equal(old.counts.skipExisting, 2);
  const next = plan(items(), {
    sameSource: SS,
    existingExternalKeys: keys("san2:k2"),
    windowTxs: [
      own({ externalId: "tx-old-a" }),
      own({ externalId: "tx-old-b" }),
      own({ externalId: "san2:k2" }),
    ],
  });
  assert.equal(next.counts.create, 0);
});

test("3s: copias de más existentes no generan nada", () => {
  const p = plan([cafe("san2:k0")], {
    sameSource: SS,
    windowTxs: [1, 2, 3, 4].map((n) => own({ externalId: `tx-old-${n}` })),
  });
  assert.equal(p.counts.create, 0);
});

test("3s: sin sameSource, otra fuente, otra fecha, otro monto u otra glosa → crea", () => {
  const run = (row: ExistingTx, over: Partial<PlanInput> = { sameSource: SS }) =>
    kinds(plan([cafe("san2:k0")], { ...over, windowTxs: [row] }));
  assert.deepEqual(run(own(), {}), ["create"]);
  assert.deepEqual(run(own({ source: "bank-sync:falabella" })), ["create"]);
  assert.deepEqual(run(own({ occurredAt: "2025-08-21" })), ["create"]);
  assert.deepEqual(run(own({ amountMinor: 10001 })), ["create"]);
  assert.deepEqual(run(own({ note: "OTRA GLOSA" })), ["create"]);
});

test("3s: pata de transferencia de la misma fuente calza aunque la nota sea otra", () => {
  const leg = (dir: "in" | "out") =>
    own({ type: "transfer", transferDirection: dir, note: "TRASPASO OTRA CUENTA" });
  assert.deepEqual(kinds(plan([cafe("san2:k0")], { sameSource: SS, windowTxs: [leg("out")] })), [
    "skip:existing",
  ]);
  assert.deepEqual(kinds(plan([cafe("san2:k0")], { sameSource: SS, windowTxs: [leg("in")] })), [
    "create",
  ]);
});

test("3s va antes de 3c y no usa sibling", () => {
  const p = plan([cafe("san2:k0")], {
    sameSource: SS,
    siblingSources: SIB,
    windowTxs: [own()],
  });
  const a = p.actions[0];
  assert.ok(a.kind === "skip:existing");
  assert.equal(a.sibling, undefined);
});

test("3m: ya guardado por el proveedor en otra cuenta del lote → skip:existing sin escribir (#24)", () => {
  const jar = acc("J", "EUR", "Wise EUR Bote");
  const main = acc("M", "EUR", "Wise EUR");
  const items = [
    { account: jar, movement: mv({ externalId: "TRANSFER:1" }) },
    { account: main, movement: mv({ externalId: "TRANSFER:2", description: "OTRO" }) },
  ];
  const stored = tx({ accountId: "M", accountName: "Wise EUR", externalId: "TRANSFER:1", source: "bank-sync:wise" });
  const p = plan(items, { providerId: "wise", windowTxs: [stored] });
  const a = p.actions.find((x) => x.kind === "skip:existing");
  assert.ok(a && a.kind === "skip:existing");
  assert.equal(a.elsewhere?.accountName, "Wise EUR");
  assert.equal(p.actions.filter((x) => x.kind === "create").length, 1);

  // Sin providerId no aplica.
  assert.ok(!plan(items, { windowTxs: [stored] }).actions.some((x) => x.kind === "skip:existing"));
  // Fila manual (source null) no aplica.
  const manual = tx({ accountId: "M", accountName: "Wise EUR", externalId: "TRANSFER:1", source: null });
  assert.ok(
    !plan(items, { providerId: "wise", windowTxs: [manual] }).actions.some(
      (x) => x.kind === "skip:existing" && x.elsewhere,
    ),
  );
});

test("3m: el mismo externalId dos veces en el lote (patas interbalance) no aplica (#24)", () => {
  const jar = acc("J", "EUR", "Wise EUR Bote");
  const main = acc("M", "EUR", "Wise EUR");
  const items = [
    { account: main, movement: mv({ externalId: "BALANCE_TRANSACTION:9", direction: "out" }) },
    { account: jar, movement: mv({ externalId: "BALANCE_TRANSACTION:9", direction: "in" }) },
  ];
  const stored = tx({
    accountId: "M",
    accountName: "Wise EUR",
    externalId: "BALANCE_TRANSACTION:9",
    source: "bank-sync:wise",
  });
  const p = plan(items, { providerId: "wise", windowTxs: [stored] });
  assert.ok(!p.actions.some((x) => x.kind === "skip:existing" && x.elsewhere));
});
