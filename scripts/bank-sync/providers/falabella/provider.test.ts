import assert from "node:assert/strict";
import { test } from "node:test";
import { findParamCollisions } from "../../core/args.ts";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ExternalAccount, ExternalMovement, ProviderContext } from "../../core/provider.ts";
import { PENDING_UNIT, PROVIDERS } from "../../core/registry.ts";
import { extractCcRows, extractCmrTables, extractLinkTexts, readFixture } from "./html-fixture.ts";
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

type Event =
  | { type: "save"; name: string; data: unknown }
  | { type: "redact"; values: string[] };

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
    redact: (...values: string[]) => void events.push({ type: "redact", values }),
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
    cmrBillingTables: async (b) => {
      stats.billingCalls.push(b);
      if (b !== "25/10/2026") throw new Error(`facturación inesperada ${b}`);
      return extractCmrTables(readFixture("cmr-facturados-25-10-2026.html"));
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
  assert.ok(c.events.some((e) => e.type === "redact" && e.values.includes("12345678-5")));
});

test("listAccounts registra la PII antes de capturar", async () => {
  const f = await runFlow();
  assert.deepEqual(
    f.accounts.map((a) => a.ref),
    ["falabella:cc:4567", "falabella:cmr:4321"],
  );
  const redactAt = f.events.findIndex(
    (e) => e.type === "redact" && e.values.includes("0 000 123456 7"),
  );
  const saveAt = f.events.findIndex((e) => e.type === "save" && e.name === "productos");
  assert.ok(redactAt >= 0 && saveAt > redactAt);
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

  const nameAt = f.events.findIndex((e) => e.type === "redact" && e.values.includes("ANA ROJAS VIDAL"));
  const firstCcSave = f.events.findIndex((e) => e.type === "save" && e.name.startsWith("cc-"));
  assert.ok(nameAt >= 0 && nameAt < firstCcSave);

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
