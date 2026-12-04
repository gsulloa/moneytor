import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { createWiseClient, resolveBaseUrl, retryDelayMs } from "./client.ts";
import type { FetchLike } from "./client.ts";

// Synthetic marker used only by the injected mock fetch implementation.
const TOKEN = "test-token";
const SIG = "firma-base64-xyz";
const BASE = "https://api.wise.com";

type Call = { url: string; headers: Record<string, string> };
function setup(responses: (Response | Error)[], sign: ((o: string) => string) | null = () => SIG) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const sensitive: string[] = [];
  const queue = [...responses];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const next = queue.shift();
    if (!next) throw new Error("cola vacía");
    if (next instanceof Error) throw next;
    return next;
  };
  const push = (m: string) => void logs.push(m);
  const client = createWiseClient({
    token: TOKEN,
    baseUrl: BASE,
    fetchImpl,
    sign,
    sleep: async (ms) => void sleeps.push(ms),
    log: { info: push, warn: push, error: push, debug: push },
    onSensitive: (...v) => void sensitive.push(...v),
  });
  return { client, calls, sleeps, logs, sensitive };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
const Q = {
  profileId: 14575282,
  balanceId: 200001,
  currency: "EUR",
  intervalStart: "2026-09-30T00:00:00.000Z",
  intervalEnd: "2026-11-01T23:59:59.999Z",
};
const leak = (e: BankSyncError, logs: string[]) => {
  for (const s of [TOKEN, "ott-1", SIG]) {
    assert.ok(!e.message.includes(s), `mensaje filtra ${s}`);
    assert.ok(!logs.join("\n").includes(s), `log filtra ${s}`);
  }
};
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof BankSyncError);
    return e;
  }
  throw new Error("no lanzó");
};

test("200 devuelve el JSON con Bearer", async () => {
  const s = setup([json([{ id: 1 }])]);
  assert.deepEqual(await s.client.listProfiles(), [{ id: 1 }]);
  assert.equal(s.calls[0].url, `${BASE}/v2/profiles`);
  assert.equal(s.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
});

test("URL del extracto", async () => {
  const s = setup([json({})]);
  await s.client.getStatement(Q);
  assert.equal(
    s.calls[0].url,
    `${BASE}/v1/profiles/14575282/balance-statements/200001/statement.json?currency=EUR&intervalStart=2026-09-30T00%3A00%3A00.000Z&intervalEnd=2026-11-01T23%3A59%3A59.999Z&type=COMPACT`,
  );
});

test("401 es auth", async () => {
  const s = setup([json({}, 401)]);
  const e = await codeOf(s.client.listProfiles());
  assert.equal(e.code, "auth");
  leak(e, s.logs);
});

test("403 con OTT y clave: reintenta firmado", async () => {
  const s = setup([json({}, 403, { "x-2fa-approval": "ott-1" }), json({ ok: true })]);
  assert.deepEqual(await s.client.getStatement(Q), { ok: true });
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].headers["x-2fa-approval"], "ott-1");
  assert.equal(s.calls[1].headers["X-Signature"], SIG);
  assert.deepEqual(s.sensitive, ["ott-1", SIG]);
  assert.ok(!s.logs.join("\n").includes("ott-1"));
});

test("403 con OTT y sin clave: config con instrucciones", async () => {
  const s = setup([json({}, 403, { "x-2fa-approval": "ott-1" })], null);
  const e = await codeOf(s.client.getStatement(Q));
  assert.equal(e.code, "config");
  assert.ok(e.message.includes("openssl genrsa"));
  assert.equal(s.calls.length, 1);
  leak(e, s.logs);
});

test("403 firmado y otra vez 403: auth", async () => {
  const s = setup([
    json({}, 403, { "x-2fa-approval": "ott-1" }),
    json({}, 403, { "x-2fa-approval": "ott-2" }),
  ]);
  const e = await codeOf(s.client.getStatement(Q));
  assert.equal(e.code, "auth");
  assert.ok(e.message.includes("firma SCA"));
  leak(e, s.logs);
});

test("403 sin header: auth con alternativa de importación", async () => {
  const s = setup([json({}, 403)]);
  const e = await codeOf(s.client.getStatement(Q));
  assert.equal(e.code, "auth");
  assert.ok(e.message.includes("/movimientos/importar"));
  leak(e, s.logs);
});

test("429 con backoff", async () => {
  let s = setup([json({}, 429, { "Retry-After": "2" }), json([])]);
  await s.client.listProfiles();
  assert.deepEqual(s.sleeps, [2000]);
  s = setup([json({}, 429), json({}, 429), json({}, 429), json([])]);
  await s.client.listProfiles();
  assert.deepEqual(s.sleeps, [1000, 2000, 4000]);
  s = setup([json({}, 429), json({}, 429), json({}, 429), json({}, 429)]);
  const e = await codeOf(s.client.listProfiles());
  assert.equal(e.code, "blocked");
  leak(e, s.logs);
});

test("respuestas anómalas son provider", async () => {
  for (const r of [json("no json {"), new Error("red caída"), json({}, 500)]) {
    const s = setup([r]);
    const e = await codeOf(s.client.listProfiles());
    assert.equal(e.code, "provider");
    leak(e, s.logs);
  }
});

test("resolveBaseUrl", () => {
  assert.equal(resolveBaseUrl(undefined), "https://api.wise.com");
  assert.equal(resolveBaseUrl("http://127.0.0.1:4010/"), "http://127.0.0.1:4010");
  assert.equal(resolveBaseUrl("http://localhost:4010"), "http://localhost:4010");
  for (const bad of ["https://evil.example.com", "http://10.0.0.1:4010"]) {
    assert.throws(
      () => resolveBaseUrl(bad),
      (e) => e instanceof BankSyncError && e.code === "config",
    );
  }
});

test("retryDelayMs", () => {
  assert.equal(retryDelayMs("5", 0), 5000);
  assert.equal(retryDelayMs("0", 0), 1000);
  assert.equal(retryDelayMs("999", 0), 60000);
  assert.equal(retryDelayMs(null, 2), 4000);
  assert.equal(retryDelayMs("Wed, 21 Oct 2026 07:28:00 GMT", 1), 2000);
});
