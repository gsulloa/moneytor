import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { Logger } from "../../core/provider.ts";
import { createBchClient } from "./client.ts";
import type { BchTransport } from "./client.ts";
import type { BchCheckingMeta, BchHolder } from "./endpoints.ts";

const fxText = (name: string): string =>
  readFileSync(`scripts/bank-sync/providers/bancochile/fixtures/${name}`, "utf8");
const log: Logger = { info() {}, warn() {}, error() {}, debug() {} };
const ACC: BchCheckingMeta = {
  ref: "bancochile:cc:5671",
  numero: "12345671",
  mascara: "****5671",
  claseCuenta: "CCNMN1",
};
const HOLDER: BchHolder = { nombreCompleto: "MARIA JOSE PEREZ SOTO", rut: "12345678-5" };

function make(transport: BchTransport, extra: { retryDelaysMs?: readonly number[] } = {}) {
  let pauses = 0;
  const sleeps: number[] = [];
  const warns: string[] = [];
  const client = createBchClient({
    transport,
    log: { ...log, warn: (m) => void warns.push(m) },
    pause: async () => {
      pauses++;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { client, pauses: () => pauses, sleeps, warns };
}

type Step = { status: number; text: string } | "throw";
function seq(...steps: Step[]) {
  let n = 0;
  const transport: BchTransport = async () => {
    const step = steps[Math.min(n, steps.length - 1)];
    n++;
    if (step === "throw") throw new Error("red");
    return step;
  };
  return { transport, calls: () => n };
}

const codeOf = (code: string) => (e: unknown) => e instanceof BankSyncError && e.code === code;

test("estados HTTP y cuerpos inesperados se traducen a errores claros", async () => {
  const run = (res: { status: number; text: string }) =>
    make(async () => res).client.productos();
  await assert.rejects(() => run({ status: 401, text: "{}" }), codeOf("auth"));
  await assert.rejects(() => run({ status: 429, text: "{}" }), codeOf("blocked"));
  await assert.rejects(
    () => run({ status: 500, text: "{}" }),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message.includes("HTTP 500"),
  );
  await assert.rejects(() => run({ status: 200, text: "<html>" }), codeOf("auth"));
  await assert.rejects(() => run({ status: 200, text: "no json" }), codeOf("provider"));
  await assert.rejects(
    () =>
      make(async () => {
        throw new Error("red");
      }).client.productos(),
    codeOf("network"),
  );
});

test("cartolaAll pide todas las páginas con fechas de medianoche de Chile", async () => {
  type Body = { cabecera: { paginacionDesde: number; fechaInicio: string; fechaFin: string } };
  const calls: { method: string; url: string; body: Body }[] = [];
  const transport: BchTransport = async (req) => {
    const body = req.body as Body;
    calls.push({ method: req.method, url: req.url, body });
    const desde = body.cabecera.paginacionDesde;
    return { status: 200, text: fxText(desde === 1 ? "cartola-p1.json" : "cartola-p2.json") };
  };
  const pages = await make(transport).client.cartolaAll(ACC, HOLDER, {
    from: "2026-10-01",
    to: "2026-10-31",
  });
  assert.equal(pages.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.cabecera.paginacionDesde, 101);
  for (const c of calls) {
    assert.equal(c.method, "POST");
    assert.ok(c.url.endsWith("bff-pper-prd-cta-movimientos/movimientos/getCartola"));
    assert.equal(c.body.cabecera.fechaInicio, "2026-10-01T03:00:00.000Z");
    assert.equal(c.body.cabecera.fechaFin, "2026-10-31T03:00:00.000Z");
  }
});

test("pause se llama n - 1 veces para n requests", async () => {
  const m = make(async () => ({ status: 200, text: "{}" }));
  await m.client.dataInicial();
  await m.client.productos();
  await m.client.productos();
  assert.equal(m.pauses(), 2);
});

test("una paginación que no avanza falla", async () => {
  const m = make(async () => ({ status: 200, text: fxText("cartola-p1.json") }));
  // p1 indica indiceTermino 100 → pide 101; la respuesta repetida vuelve a pedir 101 (no avanza).
  await assert.rejects(
    () => m.client.cartolaAll(ACC, HOLDER, { from: "2026-10-01", to: "2026-10-31" }),
    codeOf("provider"),
  );
});

test("502 seguido de 200 se reintenta y devuelve los datos", async () => {
  const t = seq({ status: 502, text: "{}" }, { status: 200, text: '{"ok":1}' });
  const m = make(t.transport);
  assert.deepEqual(await m.client.dataInicial(), { ok: 1 });
  assert.equal(t.calls(), 2);
  assert.deepEqual(m.sleeps, [3000]);
  assert.equal(m.warns.length, 1);
  assert.ok(m.warns[0].includes("HTTP 502"));
  assert.ok(m.warns[0].includes("reintento 1/2"));
});

test("502 tres veces falla con network y mensaje claro", async () => {
  const t = seq({ status: 502, text: "{}" });
  const m = make(t.transport);
  await assert.rejects(
    () => m.client.dataInicial(),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "network" &&
      e.message.includes("error temporal (HTTP 502) en datos del cliente") &&
      e.message.includes("próxima corrida"),
  );
  assert.equal(t.calls(), 3);
  assert.deepEqual(m.sleeps, [3000, 8000]);
});

test("503 y 504 también se reintentan", async () => {
  const t = seq({ status: 503, text: "{}" }, { status: 504, text: "{}" }, { status: 200, text: "{}" });
  await make(t.transport).client.dataInicial();
  assert.equal(t.calls(), 3);
});

test("401 no se reintenta", async () => {
  const t = seq({ status: 401, text: "{}" });
  const m = make(t.transport);
  await assert.rejects(() => m.client.dataInicial(), codeOf("auth"));
  assert.equal(t.calls(), 1);
  assert.equal(m.sleeps.length, 0);
});

test("429 no se reintenta", async () => {
  const t = seq({ status: 429, text: "{}" });
  const m = make(t.transport);
  await assert.rejects(() => m.client.dataInicial(), codeOf("blocked"));
  assert.equal(t.calls(), 1);
  assert.equal(m.sleeps.length, 0);
});

test("500 no se reintenta", async () => {
  const t = seq({ status: 500, text: "{}" });
  await assert.rejects(() => make(t.transport).client.dataInicial(), codeOf("provider"));
  assert.equal(t.calls(), 1);
});

test("un error de red se reintenta", async () => {
  const t = seq("throw", { status: 200, text: '{"ok":1}' });
  const m = make(t.transport);
  assert.deepEqual(await m.client.dataInicial(), { ok: 1 });
  assert.equal(t.calls(), 2);
  assert.deepEqual(m.sleeps, [3000]);
});

test("errores de red persistentes fallan con network", async () => {
  const t = seq("throw");
  await assert.rejects(
    () => make(t.transport).client.dataInicial(),
    (e) => e instanceof BankSyncError && e.code === "network" && e.message.includes("tras 3 intentos"),
  );
  assert.equal(t.calls(), 3);
});

test("las esperas son configurables", async () => {
  const ok = seq({ status: 502, text: "{}" }, { status: 502, text: "{}" }, { status: 200, text: "{}" });
  const m = make(ok.transport, { retryDelaysMs: [1, 2] });
  await m.client.dataInicial();
  assert.deepEqual(m.sleeps, [1, 2]);
  const t = seq({ status: 502, text: "{}" });
  await assert.rejects(
    () => make(t.transport, { retryDelaysMs: [] }).client.dataInicial(),
    codeOf("network"),
  );
  assert.equal(t.calls(), 1);
});

test("pause no se repite en los reintentos", async () => {
  const m = make(seq({ status: 502, text: "{}" }, { status: 200, text: "{}" }).transport);
  await m.client.dataInicial();
  assert.equal(m.pauses(), 0);
  await m.client.productos();
  assert.equal(m.pauses(), 1);
});
