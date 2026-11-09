import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findParamCollisions } from "../../core/args.ts";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ExternalAccount, ExternalMovement, ProviderContext } from "../../core/provider.ts";
import { PROVIDERS } from "../../core/registry.ts";
import type { BchTransport } from "./client.ts";
import { BCH_ENDPOINTS } from "./endpoints.ts";
import { createBancoChileProvider } from "./index.ts";

const RANGE = { from: "2026-10-01", to: "2026-10-31" };
const PASSWORD = "clave-secreta-123";
const fxText = (name: string): string =>
  readFileSync(`scripts/bank-sync/providers/bancochile/fixtures/${name}`, "utf8");

function makeCtx() {
  const logs: string[] = [];
  const saves: { name: string; data: unknown }[] = [];
  const redacted: string[] = [];
  const push = (m: string) => void logs.push(m);
  const ctx = {
    providerId: "bancochile",
    range: RANGE,
    headful: false,
    connected: false,
    includePending: false,
    log: { info: push, warn: push, error: push, debug: push },
    capture: {
      enabled: true,
      save: async (name: string, data: unknown) => void saves.push({ name, data }),
    },
    redact: (...v: string[]) => void redacted.push(...v),
    browser: async () => {
      throw new Error("sin navegador");
    },
    humanPause: async () => {},
    waitForHuman: async () => {
      throw new Error("sin 2FA manual");
    },
  } as ProviderContext;
  return { ctx, logs, saves, redacted };
}

type Body = {
  cabecera?: { paginacionDesde?: number };
  idTarjeta?: string;
  fechaFacturacion?: string;
  numeroCuenta?: string;
  tipoCliente?: string;
  tipoTarjeta?: string;
};
type Call = { method: string; path: string; body: Body | undefined };

function makeTransport() {
  const calls: Call[] = [];
  const P = BCH_ENDPOINTS;
  const transport: BchTransport = async ({ method, url, body }) => {
    const path = url.replace(/^.*\/rest\/persona\//, "");
    const b = body as Body | undefined;
    calls.push({ method, path, body: b });
    const ok = (name: string) => ({ status: 200, text: fxText(name) });
    switch (path) {
      case P.dataInicial.path:
        return ok("data-inicial.json");
      case P.productos.path:
        return ok("productos.json");
      case P.configMovimientos.path:
        return ok("config-movimientos.json");
      case P.cartola.path:
        return ok(b?.cabecera?.paginacionDesde === 101 ? "cartola-p2.json" : "cartola-p1.json");
      case P.noFacturados.path:
        if (b?.idTarjeta === "2-2QSVV-2") return ok("tc1111-no-facturados.json");
        break;
      case P.fechasFacturacion.path:
        return ok("tc1111-fechas.json");
      case P.facturadoNacional.path:
        if (b?.fechaFacturacion === "2026-10-25" && b?.numeroCuenta === "OPACO-TEST-1111%3D") {
          return ok("tc1111-nacional-2026-10-25.json");
        }
        break;
      case P.facturadoInternacional.path:
        if (b?.fechaFacturacion === "2026-10-25" && b?.numeroCuenta === "OPACO-TEST-1111%3D") {
          return ok("tc1111-internacional-2026-10-25.json");
        }
        break;
    }
    return { status: 404, text: "{}" };
  };
  return { transport, calls };
}

function makeProvider() {
  const t = makeTransport();
  let opened = 0;
  const provider = createBancoChileProvider({
    openSession: async () => {
      opened++;
      return t.transport;
    },
  });
  return { provider, calls: t.calls, opened: () => opened };
}

const CREDS = { rut: "12.345.678-5", password: PASSWORD };

async function runFlow() {
  const m = makeProvider();
  const c = makeCtx();
  await m.provider.login(c.ctx, CREDS);
  const accounts = await m.provider.listAccounts(c.ctx);
  const moves = new Map<string, ExternalMovement[]>();
  for (const ref of ["bancochile:cc:5671", "bancochile:tc:1111:CLP", "bancochile:tc:1111:USD"]) {
    const a = accounts.find((x) => x.ref === ref) as ExternalAccount;
    moves.set(ref, await m.provider.fetchMovements(c.ctx, a, RANGE));
  }
  return { ...m, ...c, accounts, moves };
}

const LINKS: [string, string][] = [
  ["bancochile:cc:5671", "bch-cc"],
  ["bancochile:tc:1111:CLP", "bch-tc-clp"],
  ["bancochile:tc:1111:USD", "bch-tc-usd"],
];

function buildItems(accounts: ExternalAccount[], moves: Map<string, ExternalMovement[]>) {
  const items: { account: LinkedAccount; movement: ExternalMovement }[] = [];
  for (const [ref, accountId] of LINKS) {
    const ext = accounts.find((a) => a.ref === ref) as ExternalAccount;
    const account: LinkedAccount = {
      externalRef: ref,
      accountId,
      accountName: ext.name,
      currency: ext.currency,
      external: ext,
    };
    for (const movement of moves.get(ref) ?? []) items.push({ account, movement });
  }
  return items;
}

const categorize = () => ({ via: "respaldo" as const, categoryId: null, name: "Por categorizar" as const });
const plan = (items: ReturnType<typeof buildItems>, existing: Set<string> = new Set()) =>
  planSync({
    range: RANGE,
    includePending: false,
    items,
    existingExternalKeys: existing,
    windowTxs: [],
    categorize: categorize as never,
  });

test("el registry carga el proveedor bancochile", async () => {
  const loader = PROVIDERS.bancochile;
  assert.ok(loader);
  const p = (await loader())();
  assert.equal(p.id, "bancochile");
  assert.equal(p.usesBrowser, true);
  assert.deepEqual(findParamCollisions(p.params), []);
});

test("flujo completo y planificación", async () => {
  const f = await runFlow();
  assert.equal(f.accounts.length, 5);
  const result = plan(buildItems(f.accounts, f.moves));
  assert.deepEqual(result.counts, {
    create: 15,
    link: 0,
    transfer: 1,
    convert: 0,
    skipExisting: 0,
    skipPending: 0,
    skipInstallment: 1,
    adopted: 0,
    review: 0,
  });
  const t = result.transfers[0];
  assert.equal(t.out.accountId, "bch-cc");
  assert.equal(t.in.accountId, "bch-tc-clp");
  assert.equal(t.out.amountMinor, 150000);
  assert.equal(t.occurredAt, "2026-10-27");
});

test("el plan es idempotente con los ids ya escritos", async () => {
  const f = await runFlow();
  const items = buildItems(f.accounts, f.moves);
  const existing = new Set(items.map((i) => `${i.account.accountId}|${i.movement.externalId}`));
  const result = plan(items, existing);
  assert.equal(result.counts.skipExisting, 17);
  assert.equal(result.counts.create, 0);
  assert.equal(result.counts.transfer, 0);
  assert.equal(result.counts.skipInstallment, 1);
});

test("dos corridas dan los mismos externalId", async () => {
  const a = await runFlow();
  const b = await runFlow();
  for (const [ref] of LINKS) {
    assert.deepEqual(
      a.moves.get(ref)?.map((m) => m.externalId),
      b.moves.get(ref)?.map((m) => m.externalId),
    );
  }
});

test("una sola sesión y bodies correctos", async () => {
  const f = await runFlow();
  assert.equal(f.opened(), 1);
  await assert.rejects(
    () => f.provider.login(makeCtx().ctx, CREDS),
    (e) => e instanceof BankSyncError && e.code === "provider",
  );
  const fechas = f.calls.find((c) => c.path === BCH_ENDPOINTS.fechasFacturacion.path);
  assert.ok(fechas?.body);
  assert.ok(!("tipoCliente" in fechas.body));
  const unb = f.calls.find((c) => c.path === BCH_ENDPOINTS.noFacturados.path);
  assert.equal(unb?.body?.tipoCliente, "T");
  assert.equal(unb?.body?.tipoTarjeta, "Visa Infinite  ");
  const periods = f.calls
    .filter((c) => c.path === BCH_ENDPOINTS.facturadoNacional.path)
    .map((c) => c.body?.fechaFacturacion);
  assert.deepEqual(periods, ["2026-10-25"]);
  // la tarjeta se consulta una sola vez aunque haya cuenta CLP y USD
  assert.equal(f.calls.filter((c) => c.path === BCH_ENDPOINTS.noFacturados.path).length, 1);
});

test("un RUT inválido no abre sesión", async () => {
  const m = makeProvider();
  await assert.rejects(
    () => m.provider.login(makeCtx().ctx, { rut: "12345678-4", password: PASSWORD }),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
  assert.equal(m.opened(), 0);
});

test("no se filtra PII en logs ni capturas", async () => {
  const f = await runFlow();
  for (const v of ["MARIA JOSE PEREZ SOTO", "12345678-5", "12345671", "PEREZ SOTO MARIA JOSE"]) {
    assert.ok(f.redacted.includes(v), v);
  }
  const logs = f.logs.join("\n");
  for (const v of [PASSWORD, "12345678", "12345671"]) assert.ok(!logs.includes(v), v);
  const dump = JSON.stringify(f.saves);
  for (const v of ["infoDataGlosaAdicional", "idMovimiento", "WISE CHILE SPA", PASSWORD]) {
    assert.ok(!dump.includes(v), v);
  }
  const names = new Set(f.saves.map((s) => s.name));
  for (const n of [
    "data-inicial",
    "productos",
    "cartola-5671",
    "no-facturados-1111",
    "facturado-nacional-1111-2026-10-25",
  ]) {
    assert.ok(names.has(n), n);
  }
});
