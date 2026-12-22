import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import {
  WISE_SESSION_EXPIRED,
  WISE_SESSION_EXPIRED_LAUNCH,
  readBalancesFromHome,
  wiseLoginWait,
  wiseSessionExpiredMessage,
} from "./web.ts";
import type { BalancesPage } from "./web.ts";

function fakePage(o: {
  goto: () => Promise<unknown>;
  resp: unknown | null;
  url?: string;
}): BalancesPage {
  return {
    goto: o.goto,
    waitForResponse: async () => {
      if (o.resp === null) throw new Error("Timeout 30000ms exceeded");
      return o.resp;
    },
    url: () => o.url ?? "https://wise.com/home",
  } as unknown as BalancesPage;
}
const fakeResp = {
  url: () => "https://wise.com/gateway/v4/profiles/123/balances",
  json: async () => [{ id: 1, currency: "EUR", type: "STANDARD" }],
};
const timeout = () => Promise.reject(new Error("page.goto: Timeout 60000ms exceeded"));
const logger = () => {
  const warns: string[] = [];
  return { warns, log: { warn: (m: string) => void warns.push(m) } };
};

test("timeout de /home sin respuesta de balances: no aborta, devuelve null y avisa", async () => {
  const { warns, log } = logger();
  const r = await readBalancesFromHome(fakePage({ goto: timeout, resp: null }), log);
  assert.equal(r, null);
  assert.equal(warns.length, 1);
  assert.ok(warns[0].includes("/home"));
});

test("timeout de /home con balances ya recibidos: los usa", async () => {
  const { warns, log } = logger();
  const r = await readBalancesFromHome(fakePage({ goto: timeout, resp: fakeResp }), log);
  assert.deepEqual(r, { raw: [{ id: 1, currency: "EUR", type: "STANDARD" }], profileId: "123" });
  assert.equal(warns.length, 1);
});

test("timeout de /home redirigido a /login: error de sesión", async () => {
  const { log } = logger();
  await assert.rejects(
    readBalancesFromHome(
      fakePage({ goto: timeout, resp: null, url: "https://wise.com/login" }),
      log,
    ),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
});

test("navegación correcta: sin aviso", async () => {
  const { warns, log } = logger();
  const r = await readBalancesFromHome(fakePage({ goto: async () => null, resp: fakeResp }), log);
  assert.deepEqual(r, { raw: [{ id: 1, currency: "EUR", type: "STANDARD" }], profileId: "123" });
  assert.equal(warns.length, 0);
});

test("mensaje de sesión expirada menciona --connect", () => {
  assert.ok(WISE_SESSION_EXPIRED.includes("--connect"));
});

test("sesión expirada con launch-chrome: sin --save-session", () => {
  const m = wiseSessionExpiredMessage(true);
  assert.ok(m.includes("--launch-chrome"));
  assert.ok(!m.includes("--save-session"));
  assert.equal(wiseSessionExpiredMessage(false), WISE_SESSION_EXPIRED);
});

test("espera de login: 180 s con launch-chrome, 300 s en headful", () => {
  const l = wiseLoginWait(true);
  assert.equal(l.timeoutMs, 180_000);
  assert.ok(l.message.includes("ventana de Chrome"));
  assert.ok(l.message.includes("Cloudflare"));
  assert.equal(wiseLoginWait(false).timeoutMs, 300_000);
});

test("redirigido a /login con mensaje de launch-chrome", async () => {
  const { log } = logger();
  await assert.rejects(
    readBalancesFromHome(
      fakePage({ goto: timeout, resp: null, url: "https://wise.com/login" }),
      log,
      WISE_SESSION_EXPIRED_LAUNCH,
    ),
    (e) => e instanceof BankSyncError && e.code === "auth" && e.message === WISE_SESSION_EXPIRED_LAUNCH,
  );
});
