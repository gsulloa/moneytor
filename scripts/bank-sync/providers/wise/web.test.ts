import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { WISE_SESSION_EXPIRED, readBalancesFromHome } from "./web.ts";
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
