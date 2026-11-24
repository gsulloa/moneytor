import assert from "node:assert/strict";
import { test } from "node:test";
import { findParamCollisions } from "../../core/args.ts";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ExternalAccount, ExternalMovement, ProviderContext } from "../../core/provider.ts";
import { PENDING_UNIT, PROVIDERS } from "../../core/registry.ts";
import {
  extractCcRows,
  extractCmrPagerPages,
  extractCmrTables,
  extractLinkTexts,
  readFixture,
} from "./html-fixture.ts";
import { createFalabellaProvider } from "./index.ts";
import type { SelectOption } from "./parse.ts";
import type { FalabellaSite } from "./site.ts";

const RANGE = { from: "2026-10-01", to: "2026-11-07" };
const NOW = new Date("2026-11-07T15:00:00.000Z");
const OPTIONS: SelectOption[] = [
  { value: "id-ult", text: "Últimos movimientos" },
  { value: "id-mes", text: "Mes en curso" },
  { value: "10/2026", text: "10/2026" },
  { value: "09/2026", text: "09/2026" },
];

type Event = { type: "save"; name: string; data: unknown };

function makeCtx(includePending = false) {
  const events: Event[] = [];
  const logs: string[] = [];
  const push = (m: string) => void logs.push(m);
  const ctx = {
    providerId: "falabella",
    range: RANGE,
    headful: false,
    connected: false,
    includePending,
    log: { info: push, warn: push, error: push, debug: push },
    capture: {
      enabled: true,
      save: async (name: string, data: unknown) => void events.push({ type: "save", name, data }),
    },
    secret: () => {},
    browser: async () => {
      throw new Error("sin navegador");
    },
    humanPause: async () => {},
    waitForHuman: async () => {
      throw new Error("sin 2FA manual");
    },
  } as ProviderContext;
  return { ctx, events, logs };
}

function fakeSite() {
  const stats = { logins: [] as { rut: string; password: string }[], billingCalls: [] as string[] };
  const site: FalabellaSite = {
    login: async (input) => void stats.logins.push(input),
    productLinkTexts: async () => extractLinkTexts(readFixture("home.html")),
    openCc: async () => OPTIONS,
    ccRows: async (o) =>
      o.value === "10/2026"
        ? extractCcRows(readFixture("cc-2026-10.html"))
        : o.value === "id-mes"
          ? extractCcRows(readFixture("cc-mes-en-curso.html"))
          : [],
    openCmr: async () => extractCmrTables(readFixture("cmr-ultimos.html")),
    cmrBillingOptions: async () => ["25/10/2026", "25/09/2026"],
    cmrBillingPages: async (b) => {
      stats.billingCalls.push(b);
      if (b !== "25/10/2026") throw new Error(`facturación inesperada ${b}`);
      return { pages: [extractCmrTables(readFixture("cmr-facturados-25-10-2026.html"))], pagerFound: true };
    },
    htmlSnapshot: async () => "<table></table>",
  };
  return { site, stats };
}

const provider = (site: FalabellaSite) =>
  createFalabellaProvider({ site: () => site, now: () => NOW });

async function runFlow(includePending = false) {
  const { site, stats } = fakeSite();
  const p = provider(site);
  const c = makeCtx(includePending);
  await p.login(c.ctx, { rut: "12.345.678-5", password: "clave-secreta" });
  const accounts = await p.listAccounts(c.ctx);
  const moves = new Map<string, ExternalMovement[]>();
  for (const a of accounts) moves.set(a.ref, await p.fetchMovements(c.ctx, a, RANGE));
  return { accounts, moves, stats, ...c };
}

function buildItems(accounts: ExternalAccount[], moves: Map<string, ExternalMovement[]>) {
  const items: { account: LinkedAccount; movement: ExternalMovement }[] = [];
  for (const ext of accounts) {
    const cc = ext.kind === "checking";
    const account: LinkedAccount = {
      externalRef: ext.ref,
      accountId: cc ? "fal-cc" : "fal-cmr",
      accountName: cc ? "Falabella CC" : "CMR",
      currency: "CLP",
      external: ext,
    };
    for (const movement of moves.get(ext.ref) ?? []) items.push({ account, movement });
  }
  return items;
}

const categorize = () => ({
  via: "respaldo" as const,
  categoryId: null,
  name: "Por categorizar" as const,
});
const plan = (
  items: ReturnType<typeof buildItems>,
  existing: Set<string> = new Set(),
  includePending = false,
) =>
  planSync({
    range: RANGE,
    includePending,
    items,
    existingExternalKeys: existing,
    windowTxs: [],
    categorize: categorize as never,
  });

async function rejectsCode(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: unknown) => e instanceof BankSyncError && e.code === code);
}

test("el registry carga el proveedor falabella", async () => {
  const loader = PROVIDERS.falabella;
  assert.ok(loader);
  const p = (await loader())();
  assert.equal(p.id, "falabella");
  assert.equal(p.usesBrowser, true);
  assert.deepEqual(findParamCollisions(p.params), []);
  assert.equal(PENDING_UNIT.falabella, null);
});

test("un RUT inválido no llega al sitio", async () => {
  const { site, stats } = fakeSite();
  await rejectsCode(
    provider(site).login(makeCtx().ctx, { rut: "12.345.678-0", password: "x" }),
    "config",
  );
  assert.equal(stats.logins.length, 0);
});

test("solo un intento de login por corrida", async () => {
  const { site, stats } = fakeSite();
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "x" });
  assert.equal(stats.logins.length, 1);
  assert.equal(stats.logins[0].rut, "12345678-5");
  await rejectsCode(p.login(c.ctx, { rut: "12.345.678-5", password: "x" }), "provider");
  assert.equal(stats.logins.length, 1);
});

test("listAccounts devuelve las cuentas y captura los productos", async () => {
  const f = await runFlow();
  assert.deepEqual(
    f.accounts.map((a) => a.ref),
    ["falabella:cc:4567", "falabella:cmr:4321"],
  );
  assert.ok(f.events.some((e) => e.type === "save" && e.name === "productos"));
});

test("flujo completo contra el motor: el pago de la CMR es una transferencia", async () => {
  const f = await runFlow();
  const cc = f.moves.get("falabella:cc:4567") ?? [];
  const cmr = f.moves.get("falabella:cmr:4321") ?? [];
  assert.equal(cc.length, 6);
  assert.equal(cmr.length, 6);
  assert.ok(!cmr.some((m) => m.description.includes("UBER") || m.description.includes("NO DEBE")));
  assert.ok(!cmr.some((m) => m.date === "2026-09-28"));
  const zm = cmr.filter((m) => m.description.includes("ZM"));
  assert.equal(zm.length, 1);
  assert.equal(zm[0].installments?.current, 1);
  assert.equal(zm[0].amountMinor, BigInt(600000));
  assert.equal(cmr.filter((m) => m.description.includes("JUMBO")).length, 1);
  assert.deepEqual(f.stats.billingCalls, ["25/10/2026"]);

  const result = plan(buildItems(f.accounts, f.moves));
  assert.equal(result.counts.review, 0);
  assert.equal(result.counts.transfer, 1);
  assert.equal(result.transfers.length, 1);
  assert.equal(result.transfers[0].out.accountId, "fal-cc");
  assert.equal(Number(result.transfers[0].out.amountMinor), 250000);
  assert.equal(result.transfers[0].in.accountId, "fal-cmr");
  assert.equal(result.counts.create, 10);
});

test("idempotencia: los ids son estables y todo queda como skip:existing", async () => {
  const f = await runFlow();
  const items = buildItems(f.accounts, f.moves);
  const existing = new Set(items.map((i) => `${i.account.accountId}|${i.movement.externalId}`));
  const result = plan(items, existing);
  assert.equal(result.counts.skipExisting, 12);
  assert.equal(result.counts.create, 0);
  assert.equal(result.counts.transfer, 0);

  const g = await runFlow();
  for (const [ref, list] of f.moves) {
    assert.deepEqual(
      (g.moves.get(ref) ?? []).map((m) => m.externalId),
      list.map((m) => m.externalId),
    );
  }
});

test("con --include-pending la CMR suma el pendiente", async () => {
  const f = await runFlow(true);
  const cmr = f.moves.get("falabella:cmr:4321") ?? [];
  assert.equal(cmr.length, 7);
  const p1 = cmr.find((m) => m.status === "pending");
  assert.ok(p1);
  assert.equal(p1.date, "2026-11-07");
});

test("listAccounts antes de login falla", async () => {
  const { site } = fakeSite();
  await rejectsCode(provider(site).listAccounts(makeCtx().ctx), "provider");
});

test("CMR: compras solo presentes en el estado de cuenta más reciente se leen (hueco)", async () => {
  const head =
    "<thead><tr><th>Fecha de compras</th><th>Descripción</th><th>Persona</th><th>Monto total</th><th>Cuotas</th><th>Cuota a pagar</th></tr></thead>";
  const recent = `<table>${head}<tbody>
    <tr><td>02/11/2026</td><td>COMPRA OKM EL PARQUE</td><td>Titular</td><td>$12.000</td><td>01/01</td><td>$12.000</td></tr>
    <tr><td>03/11/2026</td><td>AMAZON PRIME</td><td>Titular</td><td>$5.990</td><td>01/01</td><td>$5.990</td></tr>
    <tr><td>04/11/2026</td><td>SUBWAY</td><td>Titular</td><td>$7.500</td><td>01/01</td><td>$7.500</td></tr>
  </tbody></table>`;
  const older = `<table>${head}<tbody>
    <tr><td>14/10/2026</td><td>COMPRA ANTIGUA</td><td>Titular</td><td>$9.000</td><td>01/01</td><td>$9.000</td></tr>
  </tbody></table>`;
  const { site, stats } = fakeSite();
  site.openCmr = async () => extractCmrTables(readFixture("cmr-ultimos.html"));
  site.cmrBillingOptions = async () => ["22/10/2026", "22/09/2026"];
  site.cmrBillingPages = async (b) => {
    stats.billingCalls.push(b);
    return { pages: [extractCmrTables(b === "22/10/2026" ? recent : older)], pagerFound: true };
  };
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "clave-secreta" });
  const accounts = await p.listAccounts(c.ctx);
  const cmr = accounts.find((a) => a.kind === "credit_card");
  assert.ok(cmr);
  const range = { from: "2026-11-01", to: "2026-11-10" };
  const moves = await p.fetchMovements(c.ctx, cmr, range);
  assert.deepEqual(stats.billingCalls, ["22/10/2026"]);
  for (const d of ["COMPRA OKM EL PARQUE", "AMAZON PRIME", "SUBWAY"]) {
    assert.ok(moves.some((m) => m.description.includes(d)), d);
  }
  assert.equal(new Set(moves.map((m) => m.externalId)).size, moves.length);
});

test("CMR: una tabla de facturados repetida se lee una sola vez (sin external_id con índice 1)", async () => {
  const head =
    "<thead><tr><th>Fecha de compras</th><th>Descripción</th><th>Persona</th><th>Monto total</th><th>Cuotas</th><th>Cuota a pagar</th></tr></thead>";
  const facturado = `<table>${head}<tbody>
    <tr><td>14/10/2026</td><td>COMPRA UNO</td><td>Titular</td><td>$3.000</td><td>01/01</td><td>$3.000</td></tr>
    <tr><td>18/10/2026</td><td>COMPRA DOS</td><td>Titular</td><td>$4.000</td><td>01/01</td><td>$4.000</td></tr>
  </tbody></table>`;
  const { site } = fakeSite();
  site.openCmr = async () => [];
  site.cmrBillingOptions = async () => ["19/10/2026"];
  site.cmrBillingPages = async () => ({
    pages: [extractCmrTables(facturado), extractCmrTables(facturado)],
    pagerFound: true,
  });
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "clave-secreta" });
  const accounts = await p.listAccounts(c.ctx);
  const cmr = accounts.find((a) => a.kind === "credit_card");
  assert.ok(cmr);
  const moves = await p.fetchMovements(c.ctx, cmr, { from: "2026-10-11", to: "2026-10-25" });
  assert.equal(moves.length, 2);
  assert.equal(new Set(moves.map((m) => m.externalId)).size, 2);
  assert.ok(moves.every((m) => !m.externalId.endsWith("|1")));
});

test("CMR: hueco entre el estado de cuenta 19/10 y «Últimos movimientos» desde 05/11 avisa sin fallar", async () => {
  const head =
    "<thead><tr><th>Fecha de compras</th><th>Descripción</th><th>Persona</th><th>Monto total</th><th>Cuotas</th><th>Cuota a pagar</th></tr></thead>";
  const ultimos = `<table>${head}<tbody>
    <tr><td>05/11/2026</td><td>COMPRA UNO</td><td>Titular</td><td>$1.000</td><td>01/01</td><td>$1.000</td></tr>
    <tr><td>09/11/2026</td><td>COMPRA DOS</td><td>Titular</td><td>$2.000</td><td>01/01</td><td>$2.000</td></tr>
  </tbody></table>`;
  const facturado = `<table>${head}<tbody>
    <tr><td>14/10/2026</td><td>COMPRA VIEJA</td><td>Titular</td><td>$3.000</td><td>01/01</td><td>$3.000</td></tr>
    <tr><td>18/10/2026</td><td>COMPRA VIEJA DOS</td><td>Titular</td><td>$4.000</td><td>01/01</td><td>$4.000</td></tr>
  </tbody></table>`;
  const { site } = fakeSite();
  site.openCmr = async () => extractCmrTables(ultimos);
  site.cmrBillingOptions = async () => ["19/10/2026"];
  site.cmrBillingPages = async () => ({ pages: [extractCmrTables(facturado)], pagerFound: true });
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "clave-secreta" });
  const accounts = await p.listAccounts(c.ctx);
  const cmr = accounts.find((a) => a.kind === "credit_card");
  assert.ok(cmr);
  const moves = await p.fetchMovements(c.ctx, cmr, { from: "2026-10-11", to: "2026-11-10" });
  assert.equal(moves.length, 4);
  const w = p.warnings?.() ?? [];
  assert.equal(w.length, 1);
  assert.match(w[0], /el banco no muestra movimientos entre 19-10 y 04-11 \(estado de cuenta aún no publicado\)/);
  assert.match(w[0], /siguen en moneytor/);
  assert.ok(c.logs.some((l) => l.includes("entre 19-10 y 04-11")));
});

test("CMR sin hueco: no hay avisos", async () => {
  const f = await runFlow();
  const { site } = fakeSite();
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "x" });
  for (const a of await p.listAccounts(c.ctx)) await p.fetchMovements(c.ctx, a, RANGE);
  assert.deepEqual(p.warnings?.() ?? [], []);
  assert.ok(f.accounts.length > 0);
});

test("CMR sin movimientos recientes avisa sin fallar", async () => {
  const { site } = fakeSite();
  site.openCmr = async () => [];
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "x" });
  const accounts = await p.listAccounts(c.ctx);
  const cmr = accounts.find((a) => a.kind === "credit_card");
  assert.ok(cmr);
  const moves = await p.fetchMovements(c.ctx, cmr, RANGE);
  assert.ok(Array.isArray(moves));
  assert.ok((p.warnings?.() ?? []).some((w) => /no mostró movimientos recientes/.test(w)));
});

// --- Paginación de la CMR (#137) ---

const CMR_HEAD = ["Fecha de compras", "Descripción", "Persona", "Monto total", "Cuotas", "Cuota a pagar"];
const cmrTable = (rows: string[][]) => ({ headers: CMR_HEAD, rows });
const cmrRow = (date: string, desc: string, amount: string, inst = "01/01"): string[] => [
  date,
  desc,
  "Titular",
  amount,
  inst,
  amount,
];

async function readStatement(
  pages: ReturnType<typeof cmrTable>[][],
  pagerFound: boolean,
  range = { from: "2026-09-25", to: "2026-10-25" },
  emptyReason?: string,
) {
  const { site } = fakeSite();
  site.openCmr = async () => [];
  site.cmrBillingOptions = async () => ["19/10/2026"];
  site.cmrBillingPages = async () => ({ pages, pagerFound, emptyReason });
  const p = provider(site);
  const c = makeCtx();
  await p.login(c.ctx, { rut: "12.345.678-5", password: "clave-secreta" });
  const accounts = await p.listAccounts(c.ctx);
  const cmr = accounts.find((a) => a.kind === "credit_card");
  assert.ok(cmr);
  const moves = await p.fetchMovements(c.ctx, cmr, range);
  return { moves, logs: c.logs, warnings: p.warnings?.() ?? [], accounts, cmr };
}

function statementRows(): string[][] {
  const rep = (n: string) => cmrRow("05/10/2026", `COMPRA REPETIDA ${n}`, "$7.700");
  const rows: string[][] = [];
  for (let i = 0; i < 112; i++) {
    const day = String((i % 18) + 1).padStart(2, "0");
    rows.push(cmrRow(`${day}/10/2026`, `COMPRA INVENTADA ${i}`, `$${1000 + i}`));
  }
  rows[19] = rep("A"); // última de la página 1
  rows[20] = rep("A"); // primera de la página 2
  rows[70] = rep("A"); // página 4
  rows[40] = rep("B");
  rows[41] = rep("B"); // misma página 3
  rows[5] = cmrRow("28/09/2026", "COMPRA CUOTAS INVENTADA", "$90.000", "02/06");
  return rows;
}

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

test("CMR: lee las 6 páginas del estado de cuenta (5x20 + 12 = 112 filas) sin perder ni duplicar", async () => {
  const rows = statementRows();
  const pages = chunk(rows, 20).map((r) => [cmrTable(r)]);
  assert.equal(pages.length, 6);
  const r = await readStatement(pages, true);
  assert.equal(r.moves.length, 112);
  const ids = r.moves.map((m) => m.externalId);
  assert.equal(new Set(ids).size, 112);
  const repA = r.moves.filter((m) => m.description.includes("REPETIDA A"));
  assert.equal(repA.length, 3);
  assert.equal(new Set(repA.map((m) => m.externalId)).size, 3);
  const repB = r.moves.filter((m) => m.description.includes("REPETIDA B"));
  assert.equal(new Set(repB.map((m) => m.externalId)).size, 2);
  assert.ok(r.logs.some((l) => l.includes("CMR 19/10/2026") && l.includes("6 página(s), 112 fila(s)")));

  // Equivalencia: una sola tabla con las mismas filas da los mismos ids.
  const single = await readStatement([[cmrTable(rows)]], true);
  assert.deepEqual(new Set(single.moves.map((m) => m.externalId)), new Set(ids));

  // Cuotas: la 02/06 termina en skip:installment.
  const result = planSync({
    range: { from: "2026-09-25", to: "2026-10-25" },
    includePending: false,
    items: buildItems(r.accounts, new Map([[r.cmr.ref, r.moves]])),
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: categorize as never,
  });
  assert.equal(result.counts.skipInstallment, 1);
});

test("CMR: sin paginador y con >= 20 filas avisa sin fallar", async () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    cmrRow(`${String((i % 18) + 1).padStart(2, "0")}/10/2026`, `COMPRA INVENTADA ${i}`, `$${1000 + i}`),
  );
  const r = await readStatement([[cmrTable(rows)]], false);
  assert.equal(r.moves.length, 20);
  assert.ok(r.warnings.some((w) => w.includes("no se encontró el paginador")));
});

test("CMR: con la fixture paginada", async () => {
  const pages = extractCmrPagerPages(readFixture("cmr-facturado-paginado.html")).map((p) => p.tables);
  const r = await readStatement(pages, true, { from: "2026-09-15", to: "2026-10-25" });
  assert.equal(r.moves.length, 11);
  assert.equal(new Set(r.moves.map((m) => m.externalId)).size, 11);
  const peaje = r.moves.filter((m) => m.description.includes("PEAJE"));
  assert.equal(peaje.length, 3);
  assert.equal(new Set(peaje.map((m) => m.externalId)).size, 3);
});

test("CMR: un estado de cuenta con 0 filas y sin señal de vacío es error", async () => {
  await assert.rejects(
    () => readStatement([[cmrTable([])]], false),
    (e: unknown) =>
      e instanceof BankSyncError &&
      e.code === "provider" &&
      /0 filas/.test(e.message) &&
      /No se importa nada de Falabella/.test(e.message),
  );
});

test("CMR: 0 filas con evidencia de estado vacío se acepta y se registra", async () => {
  const r = await readStatement([[cmrTable([])]], false, undefined, "monto facturado $0 en la cabecera");
  assert.equal(r.moves.length, 0);
  assert.ok(r.logs.some((l) => l.includes("estado de cuenta sin movimientos")));
});
