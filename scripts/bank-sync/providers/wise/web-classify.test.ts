import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import type { DateRange, ExternalAccount } from "../../core/provider.ts";
import { hasTransferHint } from "../../core/text.ts";
import { normalizeActivities } from "./web-classify.ts";
import type { WebItem } from "./web-classify.ts";
import type { DetailBundle } from "./web-details.ts";
import { jarMembership, mergeActivities, parseActivities, parseWebBalances, webAccounts } from "./web-parse.ts";
import type { WiseActivity } from "./web-parse.ts";

const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/wise/fixtures/web/${name}`, "utf8"));

const R: DateRange = { from: "2025-08-25", to: "2025-09-08" };
const accounts = webAccounts("123456789", parseWebBalances(fx("balances-bs7.json"))!);
const STD = "wise:f7c3bc1d:EUR";
const JAR = "wise:f7c3bc1d:EUR:eur-bote";
const REC = "wise:recipient:4242:EUR";
const bridge = (): DetailBundle => fx("detail-bridge.json") as DetailBundle;
const details = new Map([["7000001", bridge()]]);
const acts = parseActivities(fx("activities-bs7.json"));
const res = normalizeActivities(acts, { range: R, accounts, details });
const byExt = (items: WebItem[], id: string) =>
  items.filter((i) => i.movement.externalId === id);

test("puente: ingreso en el destinatario y nada en cuentas Wise", () => {
  assert.deepEqual(res.recipients, [
    { ref: REC, name: "BANCO SANTANDER S.A. ··4242", kind: "checking", currency: "EUR" },
  ]);
  const onRec = res.items.filter((i) => i.ref === REC);
  assert.equal(onRec.length, 1);
  const m = onRec[0].movement;
  assert.equal(m.externalId, "TRANSFER:7000001:target");
  assert.equal(m.direction, "in");
  assert.equal(m.amountMinor, BigInt(100000));
  assert.deepEqual(m.counterAmount, { amountMinor: BigInt(1200000), currency: "CLP" });
  assert.equal(m.date, "2025-08-30");
  assert.equal(m.status, "posted");
  assert.ok(hasTransferHint(m.description));
  assert.ok(m.description.includes("1.200.000 CLP"));
  assert.ok(
    !res.items.some(
      (i) => i.ref.startsWith("wise:f7c3bc1d:") && i.movement.externalId.startsWith("TRANSFER:7000001"),
    ),
  );
});

test("carga cancelada no produce movimientos", () => {
  assert.equal(byExt(res.items, "TRANSFER:7000002").length, 0);
});

test("carga completada al jar", () => {
  const [i] = byExt(res.items, "TRANSFER:7000003");
  assert.equal(i.ref, JAR);
  assert.equal(i.movement.direction, "in");
  assert.equal(i.movement.amountMinor, BigInt(50000));
  assert.ok(hasTransferHint(i.movement.description));
  assert.ok(i.movement.description.includes("EUR BOTE"));
  assert.ok(i.movement.description.includes("550.000 CLP"));
  assert.deepEqual(i.movement.counterAmount, { amountMinor: BigInt(550000), currency: "CLP" });
});

test("pago con tarjeta con conversión", () => {
  const [i] = byExt(res.items, "CARD_TRANSACTION:7000004");
  assert.equal(i.ref, STD);
  assert.equal(i.movement.direction, "out");
  assert.equal(i.movement.amountMinor, BigInt(2345));
  assert.ok(i.movement.description.includes("25,00 USD"));
  assert.equal(i.movement.counterAmount, undefined);
});

test("EUR a EUR Bote: dos patas con el mismo id", () => {
  const legs = byExt(res.items, "CONVERSION:7000005");
  assert.equal(legs.length, 2);
  const out = legs.find((l) => l.ref === STD)!;
  const inn = legs.find((l) => l.ref === JAR)!;
  assert.equal(out.movement.direction, "out");
  assert.equal(out.movement.amountMinor, BigInt(20000));
  assert.equal(inn.movement.direction, "in");
  assert.equal(inn.movement.amountMinor, BigInt(20000));
  assert.equal(out.movement.counterAmount, undefined);
  assert.equal(inn.movement.counterAmount, undefined);
});

test("puente sin detalle y sin destinatario conocido: review con motivo", () => {
  const r = normalizeActivities(acts, { range: R, accounts, details: new Map() });
  const std = byExt(r.items, "TRANSFER:7000001").filter((i) => i.ref === STD);
  assert.equal(std.length, 1);
  assert.equal(std[0].movement.direction, "out");
  assert.equal(std[0].movement.amountMinor, BigInt(100000));
  assert.ok(std[0].movement.reviewReason?.includes("Sin detalle de Wise"));
  assert.equal(byExt(r.items, "TRANSFER:7000001:target").length, 0);
  assert.equal(r.recipients.length, 0);
  // ya aparece en «En revisión»: no se repite en la lista de no importadas
  assert.ok(!r.notes.some((n) => n.reason.includes("sin detalle de Wise") && n.date === "2025-08-30"));
  assert.ok(r.warnings.some((w) => w.includes("en revisión")));
});

test("respaldo por moneda: sin payIn ni preferredPayIn y sin balance CLP", () => {
  const b = bridge();
  b.quotes = b.quotes.map((q) => {
    const { payIn: _p, preferredPayIn: _pp, paymentOptions: _po, ...rest } = q as Record<string, unknown>;
    return rest;
  });
  const r = normalizeActivities(acts, { range: R, accounts, details: new Map([["7000001", b]]) });
  assert.equal(r.items.filter((i) => i.ref === REC).length, 1);
  assert.equal(byExt(r.items, "TRANSFER:7000001").length, 0);
});

const paidWithBalance: WiseActivity = {
  id: "x",
  type: "TRANSFER",
  resource: { type: "TRANSFER", id: 7000009 },
  thumbnail: "icon://out",
  title: "<strong>Titular Ficticio</strong>",
  description: "Enviado",
  primaryAmount: "100,50 EUR",
  status: "COMPLETED",
  finishedOn: "2025-09-02T12:00:00.000Z",
};
const balanceBundle = (): DetailBundle => ({
  ...bridge(),
  activityDetails: null,
  transfer: {
    id: 7000009,
    sourceCurrency: "EUR",
    sourceValue: 100.5,
    targetCurrency: "EUR",
    targetValue: 100,
    targetAccount: 8000001,
  },
  quotes: [{ payIn: "BALANCE" }],
});
const res8 = normalizeActivities([paidWithBalance], {
  range: R,
  accounts,
  details: new Map([["7000009", balanceBundle()]]),
});

test("pagado con saldo, misma moneda y comisión", () => {
  const out = byExt(res8.items, "TRANSFER:7000009")[0];
  assert.equal(out.ref, STD);
  assert.equal(out.movement.direction, "out");
  assert.equal(out.movement.amountMinor, BigInt(10000));
  assert.equal(out.movement.counterparty?.accountRef, REC);
  const fee = byExt(res8.items, "TRANSFER:7000009:fee")[0];
  assert.equal(fee.ref, STD);
  assert.equal(fee.movement.amountMinor, BigInt(50));
  const inn = byExt(res8.items, "TRANSFER:7000009:target")[0];
  assert.equal(inn.ref, REC);
  assert.equal(inn.movement.amountMinor, BigInt(10000));
  for (const x of [out, fee, inn]) assert.equal(x.movement.counterAmount, undefined);

  const link = (ref: string, id: string, name: string): LinkedAccount => {
    const external: ExternalAccount = { ref, name, kind: "wallet", currency: "EUR" };
    return { externalRef: ref, accountId: id, accountName: name, currency: "EUR", external };
  };
  const wise = link(STD, "wise-eur", "Wise EUR");
  const sant = link(REC, "santander", "Santander");
  const plan = planSync({
    range: R,
    includePending: false,
    items: res8.items.map((i) => ({
      account: i.ref === STD ? wise : sant,
      movement: i.movement,
    })),
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never,
  });
  assert.equal(plan.counts.transfer, 1);
  assert.equal(plan.counts.create, 1);
});

// Fixture viejo (títulos con personas, balances STANDARD y un jar "Bote")
test("carga con detalle: el monto de origen del detalle manda", () => {
  const r = normalizeActivities(acts, {
    range: R,
    accounts,
    details: new Map([
      [
        "7000003",
        {
          activityDetails: null,
          transfer: {
            id: 7000003,
            sourceValue: 550001,
            sourceCurrency: "CLP",
            targetValue: 500,
            targetCurrency: "EUR",
          },
          quotes: [],
          accounts: [],
        },
      ],
    ]),
  });
  const [i] = byExt(r.items, "TRANSFER:7000003");
  assert.equal(i.movement.counterAmount?.amountMinor, BigInt(550001));
});

test("pagado con saldo entre monedas a cuenta propia: counterAmount en ambas patas", () => {
  const accountsUsd = webAccounts("123456789", [
    { id: 2001, currency: "EUR", type: "STANDARD", name: null },
    { id: 2003, currency: "USD", type: "STANDARD", name: null },
  ]);
  const act: WiseActivity = {
    ...paidWithBalance,
    resource: { type: "TRANSFER", id: 7000010 },
    primaryAmount: "1.000,00 EUR",
    secondaryAmount: "1.850,00 USD",
  };
  const b: DetailBundle = {
    ...bridge(),
    activityDetails: null,
    transfer: {
      id: 7000010,
      sourceCurrency: "USD",
      sourceValue: 1850,
      targetCurrency: "EUR",
      targetValue: 1000,
      targetAccount: 8000001,
    },
    quotes: [{ payIn: "BALANCE" }],
  };
  const r = normalizeActivities([act], {
    range: R,
    accounts: accountsUsd,
    details: new Map([["7000010", b]]),
  });
  const out = r.items.find((i) => i.movement.externalId === "TRANSFER:7000010")!;
  assert.equal(out.ref, "wise:f7c3bc1d:USD");
  assert.equal(out.movement.amountMinor, BigInt(185000));
  assert.deepEqual(out.movement.counterAmount, { amountMinor: BigInt(100000), currency: "EUR" });
  const inn = byExt(r.items, "TRANSFER:7000010:target")[0];
  assert.equal(inn.ref, REC);
  assert.equal(inn.movement.amountMinor, BigInt(100000));
  assert.deepEqual(inn.movement.counterAmount, { amountMinor: BigInt(185000), currency: "USD" });
  assert.equal(byExt(r.items, "TRANSFER:7000010:fee").length, 0);
});

const thirdParty = (): DetailBundle => {
  const b = balanceBundle();
  (b.accounts[0] as Record<string, unknown>).ownedByCustomer = false;
  return b;
};

test("puente a un tercero (ownedByCustomer false): no se importa ni se ofrece", () => {
  const b = bridge();
  (b.accounts[0] as Record<string, unknown>).ownedByCustomer = false;
  const r = normalizeActivities(acts, { range: R, accounts, details: new Map([["7000001", b]]) });
  assert.equal(r.recipients.length, 0);
  assert.ok(!r.items.some((i) => i.movement.externalId.startsWith("TRANSFER:7000001")));
  assert.ok(r.warnings.some((w) => w.includes("terceros")));
  assert.ok(!r.warnings.some((w) => w.includes("Titular")));
});

test("pagado con saldo a un tercero: solo el gasto del balance", () => {
  const r = normalizeActivities([paidWithBalance], {
    range: R,
    accounts,
    details: new Map([["7000009", thirdParty()]]),
  });
  assert.equal(r.items.length, 1);
  const out = r.items[0];
  assert.equal(out.movement.externalId, "TRANSFER:7000009");
  assert.equal(out.ref, STD);
  assert.equal(out.movement.amountMinor, BigInt(10050));
  assert.equal(out.movement.counterparty?.accountRef, undefined);
  assert.equal(out.movement.counterAmount, undefined);
  assert.equal(r.recipients.length, 0);
});

test("propiedad por nombre del titular cuando falta ownedByCustomer", () => {
  const b = bridge();
  delete (b.accounts[0] as Record<string, unknown>).ownedByCustomer;
  const run = (holderNames?: string[]) =>
    normalizeActivities(acts, {
      range: R,
      accounts,
      details: new Map([["7000001", b]]),
      ...(holderNames ? { holderNames } : {}),
    });
  const own = run(["Titular Ficticio"]);
  assert.equal(own.recipients.length, 1);
  assert.ok(!own.warnings.some((w) => w.includes("no se pudo confirmar")));
  const other = run(["Otra Persona"]);
  assert.equal(other.recipients.length, 0);
  assert.ok(other.warnings.some((w) => w.includes("terceros")));
  const unknown = run();
  assert.equal(unknown.recipients.length, 1);
  assert.ok(unknown.warnings.some((w) => w.includes("no se pudo confirmar")));
});

const OCT: DateRange = { from: "2026-10-01", to: "2026-10-31" };
const oldActs = (): WiseActivity[] => parseActivities(fx("activities-2026-10.json"));
const oldAccounts = webAccounts("12345678", parseWebBalances(fx("balances.json"))!);
const K = "wise:7c222fb2";

test("envíos sin detalle con balances en las dos monedas (fixture)", () => {
  const { items, warnings } = normalizeActivities(oldActs(), {
    range: OCT,
    accounts: oldAccounts,
    details: new Map(),
  });
  const byId = (id: string, ref: string) =>
    items.find((i) => i.movement.externalId === id && i.ref === ref)?.movement;
  const id = (n: number) => `${n === 11 ? "MYSTERY" : "TRANSFER"}:${9000000 + n}`;

  const a1 = byId(id(1), `${K}:EUR`);
  assert.ok(a1);
  assert.equal(a1.direction, "out");
  assert.equal(a1.amountMinor, BigInt(123456));
  assert.ok(a1.reviewReason?.includes("Sin detalle de Wise"));
  assert.equal(a1.date, "2026-10-10");
  assert.ok(a1.description.includes("TRANSFERENCIA WISE A TITULAR FICTICIO - 1.300.000 CLP"));
  assert.ok(hasTransferHint(a1.description));

  const a2 = byId(id(2), `${K}:EUR`);
  assert.equal(a2?.direction, "in");
  assert.equal(a2?.amountMinor, BigInt(5000));

  const a3 = byId(`CARD_TRANSACTION:${9000000 + 3}`, `${K}:EUR`);
  assert.equal(a3?.direction, "out");
  assert.equal(a3?.amountMinor, BigInt(1230));
  assert.equal(a3?.counterparty?.name, "Comercio & Cía");

  const a4 = byId(`BALANCE_DEPOSIT:${9000000 + 4}`, `${K}:EUR`);
  assert.equal(a4?.direction, "in");
  assert.equal(a4?.amountMinor, BigInt(50000));
  assert.ok(a4 && hasTransferHint(a4.description));

  const cid = `CONVERSION:${9000000 + 5}`;
  const out = byId(cid, `${K}:EUR`);
  const inn = byId(cid, `${K}:CLP`);
  assert.equal(out?.direction, "out");
  assert.equal(out?.amountMinor, BigInt(10000));
  assert.equal(inn?.direction, "in");
  assert.equal(inn?.amountMinor, BigInt(105000));

  assert.equal(byId(id(6), `${K}:EUR`), undefined);
  const a7 = byId(id(7), `${K}:EUR`);
  assert.equal(a7?.status, "pending");
  assert.equal(a7?.date, "2026-10-25");
  const a8 = byId(`CARD_TRANSACTION:${9000000 + 8}`, `${K}:JPY`);
  assert.equal(a8?.amountMinor, BigInt(1500));
  assert.equal(byId(id(9), `${K}:EUR`), undefined);
  assert.equal(byId(id(10), `${K}:EUR`)?.date, "2026-10-01");
  assert.equal(byId(id(11), `${K}:EUR`), undefined);

  assert.ok(warnings.some((w) => w.includes("1 actividades sin dirección reconocible")));
  assert.ok(!warnings.join(" ").includes("Titular"));
  assert.ok(!warnings.join(" ").includes("Comercio"));
});

test("una conversión sin balance destino emite una sola pata", () => {
  const onlyEur = webAccounts("12345678", [{ id: 1, currency: "EUR", type: "STANDARD", name: null }]);
  const { items } = normalizeActivities(oldActs(), { range: OCT, accounts: onlyEur, details: new Map() });
  const conv = items.filter((i) => i.movement.externalId.startsWith("CONVERSION:"));
  assert.equal(conv.length, 1);
  assert.equal(conv[0].ref, `${K}:EUR`);
});

test("normalizeActivities deduplica", () => {
  const run = (a: WiseActivity[]) =>
    normalizeActivities(a, { range: OCT, accounts: oldAccounts, details: new Map() });
  assert.equal(run([...oldActs(), ...oldActs()]).items.length, run(oldActs()).items.length);
});

test("una conversión se planifica como una sola transferencia", () => {
  const { items } = normalizeActivities(oldActs(), {
    range: OCT,
    accounts: oldAccounts,
    details: new Map(),
  });
  const link = (ref: string): LinkedAccount => {
    const cur = ref.slice(-3);
    const external: ExternalAccount = { ref, name: `Wise ${cur}`, kind: "wallet", currency: cur };
    return {
      externalRef: ref,
      accountId: `wise-${cur.toLowerCase()}`,
      accountName: external.name,
      currency: cur,
      external,
    };
  };
  const conv = items
    .filter((i) => i.movement.externalId.startsWith("CONVERSION:"))
    .map((i) => ({ account: link(i.ref), movement: i.movement }));
  assert.equal(conv.length, 2);
  const result = planSync({
    range: OCT,
    includePending: false,
    items: conv,
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never,
  });
  assert.equal(result.counts.transfer, 1);
  assert.equal(result.counts.create, 0);
});

test("de punta a punta con el motor: puente y carga al jar", () => {
  const rec = res.items.find((i) => i.ref === REC)!;
  const jar = res.items.find((i) => i.ref === JAR)!;
  const link = (ref: string, id: string, name: string, currency: string): LinkedAccount => {
    const external: ExternalAccount = { ref, name, kind: "checking", currency };
    return { externalRef: ref, accountId: id, accountName: name, currency, external };
  };
  const bch = link("bancochile:cc-1234", "bch", "Banco de Chile", "CLP");
  const bchMv = (
    externalId: string,
    date: string,
    amount: number,
    description = "TRASPASO A:WISE CHILE SPA",
  ) => ({
    account: bch,
    movement: {
      externalId,
      date,
      direction: "out" as const,
      amountMinor: BigInt(amount),
      description,
      status: "posted" as const,
    },
  });
  const p = planSync({
    range: R,
    includePending: false,
    items: [
      { account: link(REC, "santander", "Santander EUR", "EUR"), movement: rec.movement },
      { account: link(JAR, "wise-bote", "Wise EUR Bote", "EUR"), movement: jar.movement },
      bchMv("cc-5", "2025-09-02", 1200000),
      bchMv("cc-7", "2025-09-04", 550000),
      bchMv("cc-6", "2025-09-02", 1400000, "TRASPASO A:TITULAR EJEMPLO"),
    ],
    existingExternalKeys: new Set(),
    windowTxs: [],
    providerLabel: "Wise",
    categorize: (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never,
  });
  assert.equal(p.counts.transfer, 2);
  assert.equal(p.counts.review, 0);
  assert.equal(p.counts.create, 1);
  const reasons = p.actions.map((a) => a.reason).join(" | ");
  const motive = "monto exacto entre monedas (informado por Wise)";
  assert.equal(reasons.split(motive).length - 1, 2, reasons);
  assert.ok(!reasons.includes("tasa"), reasons);
});

// --- BS-11 (#54) ---

const R11: DateRange = { from: "2025-07-01", to: "2025-09-08" };
const acts11 = parseActivities(fx("activities-bs11.json"));
const combined = (): DetailBundle => fx("detail-combined-bs11.json") as DetailBundle;
const detailsBs11 = () => new Map([["7000001", combined()]]);
const SANT_ACC: LinkedAccount = {
  externalRef: REC,
  accountId: "santander",
  accountName: "Santander EUR",
  currency: "EUR",
  external: { ref: REC, name: "Santander EUR", kind: "checking", currency: "EUR" },
};
const BCH_ACC: LinkedAccount = {
  externalRef: "bancochile:cc-1234",
  accountId: "bch",
  accountName: "Banco de Chile",
  currency: "CLP",
  external: { ref: "bancochile:cc-1234", name: "Banco de Chile", kind: "checking", currency: "CLP" },
};
const bchMv11 = (externalId: string, date: string, amount: number, description = "TRASPASO A:WISE CHILE SPA") => ({
  account: BCH_ACC,
  movement: {
    externalId,
    date,
    direction: "out" as const,
    amountMinor: BigInt(amount),
    description,
    status: "posted" as const,
  },
});
const categorize11 = (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never;
const MOTIVE = "monto exacto entre monedas (informado por Wise)";

test("BS-11: envío de 1.000 EUR con detalle sintético: counterAmount = monto pagado y comisión en la glosa", () => {
  const r = normalizeActivities(acts11, { range: R11, accounts, details: detailsBs11() });
  const [leg] = byExt(r.items, "TRANSFER:7000001:target");
  assert.equal(leg.ref, REC);
  assert.equal(leg.movement.amountMinor, BigInt(100000));
  assert.deepEqual(leg.movement.counterAmount, { amountMinor: BigInt(1200000), currency: "CLP" });
  const d = leg.movement.description;
  assert.ok(d.includes("1.200.000 CLP"), d);
  assert.ok(d.includes("COMISION WISE 12.000 CLP"), d);
  assert.ok(!d.includes("1.188.000"), d);
  assert.ok(hasTransferHint(d));
  assert.ok(
    !r.items.some(
      (i) => i.ref.startsWith("wise:f7c3bc1d:") && i.movement.externalId.startsWith("TRANSFER:7000001"),
    ),
  );
});

test("BS-11: actividad sin detalle se asigna por heurística al destinatario propio conocido", () => {
  const r = normalizeActivities(acts11, { range: R11, accounts, details: detailsBs11() });
  const [leg] = byExt(r.items, "TRANSFER:7000011:target");
  assert.equal(leg.ref, REC);
  assert.equal(leg.movement.amountMinor, BigInt(180000));
  assert.deepEqual(leg.movement.counterAmount, { amountMinor: BigInt(2160000), currency: "CLP" });
  assert.ok(leg.movement.description.includes("2.160.000 CLP"));
  assert.ok(
    r.notes.some(
      (n) =>
        n.date === "2025-07-10" && n.reason.includes("sin detalle de Wise") && n.reason.includes("se asignó"),
    ),
  );
});

test("BS-11: sin destinatario conocido ni balance → skip no_detail listado en notas", () => {
  const only = webAccounts("123456789", [{ id: 1, currency: "JPY", type: "STANDARD", name: null }]);
  const r = normalizeActivities(acts11, { range: R11, accounts: only, details: new Map() });
  assert.ok(!r.items.some((i) => i.movement.externalId.startsWith("TRANSFER:7000011")));
  const withReason = r.notes.filter((n) => n.reason.includes("sin detalle de Wise"));
  assert.equal(withReason.length, 2);
});

test("BS-11: de punta a punta con el motor: monto exacto entre monedas contra Banco de Chile", () => {
  const r = normalizeActivities(acts11, { range: R11, accounts, details: detailsBs11() });
  const recs = r.items.filter((i) => i.ref === REC);
  assert.equal(recs.length, 2);
  const p = planSync({
    range: R11,
    includePending: false,
    items: [
      ...recs.map((i) => ({ account: SANT_ACC, movement: i.movement })),
      bchMv11("cc-5", "2025-08-30", 1200000),
      bchMv11("cc-9", "2025-07-10", 2160000),
      bchMv11("cc-6", "2025-08-30", 1400000, "TRASPASO A:TITULAR EJEMPLO"),
    ],
    existingExternalKeys: new Set(),
    windowTxs: [],
    providerLabel: "Wise",
    categorize: categorize11,
  });
  assert.equal(p.counts.transfer, 2);
  assert.equal(p.counts.review, 0);
  const reasons = p.actions.map((a) => a.reason).join(" | ");
  assert.equal(reasons.split(MOTIVE).length - 1, 2, reasons);
  assert.ok(!reasons.includes("tasa"), reasons);
});

test("BS-11: convert:transfer contra Banco de Chile guardado (creado por bank-sync)", () => {
  const r = normalizeActivities(acts11, { range: R11, accounts, details: detailsBs11() });
  const leg = byExt(r.items, "TRANSFER:7000001:target")[0];
  const p = planSync({
    range: R11,
    includePending: false,
    items: [{ account: SANT_ACC, movement: leg.movement }],
    existingExternalKeys: new Set(),
    windowTxs: [
      {
        id: "x-1",
        accountId: "bch",
        accountName: "Banco de Chile",
        accountCurrency: "CLP",
        type: "expense",
        transferDirection: null,
        amountMinor: 1200000,
        occurredAt: "2025-08-30",
        externalId: "cc-5",
        source: "bank-sync:bancochile",
        note: "TRASPASO A:WISE CHILE SPA",
        createdByBankSync: true,
      },
    ],
    providerLabel: "Wise",
    categorize: categorize11,
  });
  assert.deepEqual(
    p.actions.map((a) => a.kind),
    ["convert:transfer"],
  );
  assert.ok(p.actions[0].reason.includes(MOTIVE), p.actions[0].reason);
});

test("BS-11: pagado con saldo entre monedas usa el total pagado en la pata de salida", () => {
  const accountsUsd = webAccounts("123456789", [
    { id: 2001, currency: "EUR", type: "STANDARD", name: null },
    { id: 2003, currency: "USD", type: "STANDARD", name: null },
  ]);
  const act: WiseActivity = {
    ...paidWithBalance,
    resource: { type: "TRANSFER", id: 7000010 },
    primaryAmount: "1.000,00 EUR",
    secondaryAmount: "1.850,00 USD",
  };
  const b: DetailBundle = {
    ...bridge(),
    activityDetails: null,
    transfer: {
      id: 7000010,
      sourceCurrency: "USD",
      sourceValue: 1850,
      invoiceAmount: 1860,
      feeAmount: 10,
      targetCurrency: "EUR",
      targetValue: 1000,
      targetAccount: 8000001,
    },
    quotes: [{ payIn: "BALANCE" }],
  };
  const r = normalizeActivities([act], {
    range: R,
    accounts: accountsUsd,
    details: new Map([["7000010", b]]),
  });
  const out = r.items.find((i) => i.movement.externalId === "TRANSFER:7000010")!;
  assert.equal(out.ref, "wise:f7c3bc1d:USD");
  assert.equal(out.movement.amountMinor, BigInt(186000));
  const inn = byExt(r.items, "TRANSFER:7000010:target")[0];
  assert.deepEqual(inn.movement.counterAmount, { amountMinor: BigInt(186000), currency: "USD" });
  assert.ok(inn.movement.description.includes("COMISION WISE 10,00 USD"), inn.movement.description);
});

// --- #19: movimientos internos con jars y cargos del saldo remunerado ---

const acts19 = parseActivities(fx("activities-jar-19.json"));
const r19 = normalizeActivities(acts19, { range: R, accounts, details: new Map() });
const legsOf = (items: WebItem[], id: string) => items.filter((i) => i.movement.externalId === id);

test("#19: movimiento interno hacia el jar (dos patas con el mismo id)", () => {
  const l = legsOf(r19.items, "BALANCE_TRANSACTION:7100001");
  assert.equal(l.length, 2);
  const out = l.find((i) => i.ref === STD);
  const inn = l.find((i) => i.ref === JAR);
  assert.equal(out?.movement.direction, "out");
  assert.equal(inn?.movement.direction, "in");
  assert.equal(out?.movement.amountMinor, BigInt(12000));
  assert.equal(inn?.movement.amountMinor, BigInt(12000));
  assert.equal(out?.movement.reviewReason, undefined);
  assert.ok(out?.movement.description.includes("EUR BOTE"));
});

test("#19: movimiento interno desde el jar", () => {
  const l = legsOf(r19.items, "BALANCE_TRANSACTION:7100002");
  assert.equal(l.find((i) => i.ref === JAR)?.movement.direction, "out");
  assert.equal(l.find((i) => i.ref === STD)?.movement.direction, "in");
  assert.equal(l[0].movement.amountMinor, BigInt(4050));
});

test("#19: jar deducido cuando el título no calza y hay un único jar", () => {
  const l = legsOf(r19.items, "BALANCE_TRANSACTION:7100003");
  assert.equal(l.length, 2);
  assert.equal(l.find((i) => i.ref === STD)?.movement.direction, "out");
  assert.equal(l.find((i) => i.ref === JAR)?.movement.direction, "in");
  assert.ok(l.every((i) => i.movement.reviewReason === undefined));
  assert.ok(r19.notes.some((n) => n.reason.includes("único jar")));
  assert.ok(r19.warnings.some((w) => w.includes("por deducción")));
});

test("#19: cargo del saldo remunerado en el jar nombrado", () => {
  const l = legsOf(r19.items, "ACCRUAL_CHARGE:7100004");
  assert.equal(l.length, 1);
  assert.equal(l[0].ref, JAR);
  assert.equal(l[0].movement.direction, "out");
  assert.equal(l[0].movement.amountMinor, BigInt(7));
  assert.equal(l[0].movement.reviewReason, undefined);
  assert.ok(l[0].movement.description.startsWith("COMISION SALDO REMUNERADO"));
  assert.equal(hasTransferHint(l[0].movement.description), false);
});

test("#19: cargo con cuenta incierta va a revisión en el saldo principal", () => {
  const l = legsOf(r19.items, "ACCRUAL_CHARGE:7100005");
  assert.equal(l.length, 1);
  assert.equal(l[0].ref, STD);
  assert.equal(l[0].movement.direction, "out");
  assert.ok(l[0].movement.reviewReason?.includes("jar o en el saldo principal"));
  assert.ok(!r19.notes.some((n) => n.reason.includes("jar o en el saldo principal")));
  assert.ok(r19.warnings.some((w) => w.includes("saldo remunerado quedaron en revisión")));
});

test("#19: abono de intereses con signo +", () => {
  const l = legsOf(r19.items, "ACCRUAL_CHARGE:7100006");
  assert.equal(l[0].ref, JAR);
  assert.equal(l[0].movement.direction, "in");
  assert.equal(l[0].movement.amountMinor, BigInt(3));
  assert.equal(l[0].movement.description, "INTERESES SALDO REMUNERADO EUR BOTE");
});

const assetsAct = (): WiseActivity => ({
  ...acts19[3],
  title: "<strong>Comisión de Wise Assets Europe</strong>",
  shortTitle: "<strong>Comisión de Wise Assets Europe</strong>",
});
const jar2 = webAccounts("123456789", [
  { id: 2001, currency: "EUR", type: "STANDARD", name: null },
  { id: 2002, currency: "EUR", type: "SAVINGS", name: "EUR Bote" },
  { id: 2003, currency: "EUR", type: "SAVINGS", name: "EUR Viaje" },
]);

test("#19: Wise Assets va al jar único sin revisión y con nota", () => {
  const r = normalizeActivities([assetsAct()], { range: R, accounts, details: new Map() });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].ref, JAR);
  assert.equal(r.items[0].movement.direction, "out");
  assert.equal(r.items[0].movement.reviewReason, undefined);
  assert.ok(r.notes.some((n) => n.reason.includes("(Wise Assets) asignado a tu jar en EUR")));
  assert.ok(!r.warnings.some((w) => w.includes("en revisión")));
});

test("#19: Wise Assets con varios jars en la moneda va a revisión", () => {
  const r = normalizeActivities([assetsAct()], { range: R, accounts: jar2, details: new Map() });
  assert.equal(r.items[0].ref, STD);
  assert.ok(r.items[0].movement.reviewReason?.includes("hay varios jars en EUR"));
});

test("#19: Wise Assets sin jar va a revisión", () => {
  const noJars = webAccounts("123456789", [{ id: 2001, currency: "EUR", type: "STANDARD", name: null }]);
  const r = normalizeActivities([assetsAct()], { range: R, accounts: noJars, details: new Map() });
  assert.equal(r.items[0].ref, STD);
  assert.ok(r.items[0].movement.reviewReason?.includes("no hay un jar conocido en EUR"));
});

test("#19: título con jar conocido sigue yendo a ese jar", () => {
  const r = normalizeActivities([acts19[3]], { range: R, accounts: jar2, details: new Map() });
  assert.equal(r.items[0].ref, JAR);
  assert.equal(r.items[0].movement.reviewReason, undefined);
});

test("#19: lo que queda en revisión no se repite en las notas", () => {
  const r = normalizeActivities([acts19[4], assetsAct()], {
    range: R,
    accounts: jar2,
    details: new Map(),
  });
  assert.equal(r.items.filter((i) => i.movement.reviewReason).length, 2);
  assert.equal(r.notes.length, 0);
});

test("#19: ninguna actividad de la fixture queda sin dirección", () => {
  assert.ok(!r19.warnings.some((w) => w.includes("sin dirección reconocible")));
});

test("#19: sin jars conocidos", () => {
  const noJars = webAccounts("123456789", [{ id: 2001, currency: "EUR", type: "STANDARD", name: null }]);
  const r = normalizeActivities(acts19, { range: R, accounts: noJars, details: new Map() });
  const l = legsOf(r.items, "BALANCE_TRANSACTION:7100001");
  assert.equal(l.length, 1);
  assert.equal(l[0].ref, STD);
  assert.equal(l[0].movement.direction, "out");
  assert.ok(l[0].movement.reviewReason?.includes("no hay jars conocidos"));
  const f = legsOf(r.items, "ACCRUAL_CHARGE:7100005");
  assert.equal(f[0].ref, STD);
  // el título nombra algo que no es la moneda ni un jar conocido: revisión
  assert.ok(f[0].movement.reviewReason?.includes("no calza con ningún jar conocido"));
});

test("#19: título que nombra solo la moneda", () => {
  const a: WiseActivity = {
    ...acts19[0],
    shortTitle: "A <strong>EUR</strong>",
    title: "A <strong>EUR</strong>",
  };
  const r = normalizeActivities([a], { range: R, accounts, details: new Map() });
  assert.equal(r.items.find((i) => i.ref === JAR)?.movement.direction, "out");
  assert.equal(r.items.find((i) => i.ref === STD)?.movement.direction, "in");
});

test("#19: cargo sin señales de dirección se propone como gasto en revisión", () => {
  const a: WiseActivity = {
    ...acts19[3],
    type: "ACCRUAL",
    thumbnail: null,
    category: "GENERAL",
  };
  const r = normalizeActivities([a], { range: R, accounts, details: new Map() });
  assert.equal(r.items[0].ref, JAR);
  assert.equal(r.items[0].movement.direction, "out");
  assert.ok(r.items[0].movement.reviewReason?.includes("cobro o un abono"));
});

test("#19: lo ya importado no se duplica en el motor", () => {
  const link = (ref: string, id: string, name: string): LinkedAccount => {
    const external: ExternalAccount = { ref, name, kind: "wallet", currency: "EUR" };
    return { externalRef: ref, accountId: id, accountName: name, currency: "EUR", external };
  };
  const wise = link(STD, "wise-eur", "Wise EUR");
  const bote = link(JAR, "wise-bote", "Wise EUR Bote");
  const items = legsOf(r19.items, "BALANCE_TRANSACTION:7100001").map((i) => ({
    account: i.ref === STD ? wise : bote,
    movement: i.movement,
  }));
  const plan = (existing: string[]) =>
    planSync({
      range: R,
      includePending: false,
      items,
      existingExternalKeys: new Set(existing),
      windowTxs: [],
      categorize: (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never,
    });
  const done = plan([
    "wise-eur|BALANCE_TRANSACTION:7100001",
    "wise-bote|BALANCE_TRANSACTION:7100001",
  ]);
  assert.equal(done.counts.skipExisting, 2);
  assert.equal(done.counts.transfer, 0);
  assert.equal(done.counts.create, 0);
  assert.equal(plan([]).counts.transfer, 1);
});

test("#19: dirección no reconocible detalla la actividad", () => {
  const { notes, warnings } = normalizeActivities(oldActs(), {
    range: OCT,
    accounts: oldAccounts,
    details: new Map(),
  });
  assert.ok(notes.some((n) => n.reason.includes("dirección no reconocible (tipo MYSTERY")));
  assert.ok(warnings.some((w) => w.includes("1 actividades sin dirección reconocible")));
  assert.ok(warnings.some((w) => w.includes("MYSTERY/MYSTERY ×1")));
});

// #24: movimientos hechos desde el jar (pertenencia a la lista del jar).
const f24 = fx("activities-jar-24.json") as { main: unknown; jar: unknown };
const main24 = parseActivities(f24.main);
const jar24 = parseActivities(f24.jar);
const all24 = mergeActivities(main24, jar24);
const eurBote = accounts.find((a) => a.balanceType === "SAVINGS")!;
const jarOf24 = jarMembership([{ jar: eurBote, activities: jar24 }]);

test("jar #24: el envío de la lista del jar sale del jar, no del saldo principal", () => {
  const r = normalizeActivities(all24, { range: R, accounts, details: new Map(), jarOf: jarOf24 });
  const a = byExt(r.items, "TRANSFER:8800001");
  assert.equal(a.length, 1);
  assert.equal(a[0].ref, JAR);
  assert.equal(a[0].movement.direction, "out");
  assert.ok(!r.items.some((i) => i.ref === STD && i.movement.externalId === "TRANSFER:8800001"));
  const b = byExt(r.items, "BALANCE_TRANSACTION:8800002");
  assert.equal(b.length, 2);
  assert.equal(b.find((i) => i.ref === STD)?.movement.direction, "out");
  assert.equal(b.find((i) => i.ref === JAR)?.movement.direction, "in");
  const c = byExt(r.items, "TRANSFER:8800003");
  assert.equal(c.length, 1);
  assert.equal(c[0].ref, JAR);
  assert.equal(c[0].movement.direction, "in");
  const d = byExt(r.items, "TRANSFER:8800004");
  assert.equal(d.length, 1);
  assert.equal(d[0].ref, STD);
  assert.equal(d[0].movement.direction, "out");
  assert.equal(byExt(r.items, "TRANSFER:8800006").length, 0);
});

test("jar #24: sin jarOf, el envío y la carga van al saldo principal", () => {
  const r = normalizeActivities(all24, { range: R, accounts, details: new Map() });
  assert.equal(byExt(r.items, "TRANSFER:8800001")[0].ref, STD);
  assert.equal(byExt(r.items, "TRANSFER:8800003")[0].ref, STD);
});
