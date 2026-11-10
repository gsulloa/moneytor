import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "./errors.ts";
import { gotoWithRetry, isTransientNavError } from "./nav.ts";
import type { GotoPage } from "./nav.ts";

function fakePage(steps: (Error | number)[]) {
  const calls: string[] = [];
  const page: GotoPage = {
    goto: async (url) => {
      calls.push(url);
      const step = steps[Math.min(calls.length - 1, steps.length - 1)];
      if (step instanceof Error) throw step;
      return { status: () => step };
    },
  };
  return { page, calls };
}
const opts = () => {
  const state = { pauses: 0, warns: [] as string[] };
  return {
    state,
    o: {
      timeoutMs: 1000,
      pause: async () => void state.pauses++,
      log: { warn: (m: string) => void state.warns.push(m) },
    },
  };
};
const aborted = () => new Error("page.goto: net::ERR_ABORTED at https://www.bancofalabella.cl/");

test("isTransientNavError", () => {
  assert.equal(isTransientNavError(aborted()), true);
  assert.equal(isTransientNavError(new Error("net::ERR_CONNECTION_RESET")), true);
  assert.equal(isTransientNavError(new Error("page.goto: Timeout 30000ms exceeded.")), true);
  const t = new Error("x");
  t.name = "TimeoutError";
  assert.equal(isTransientNavError(t), true);
  assert.equal(isTransientNavError(new Error("net::ERR_NAME_NOT_RESOLVED")), false);
  assert.equal(isTransientNavError(new Error("otra cosa")), false);
  assert.equal(isTransientNavError("texto"), false);
});

test("reintenta una vez ante un error transitorio y se recupera", async () => {
  const { page, calls } = fakePage([aborted(), 200]);
  const { o, state } = opts();
  const resp = await gotoWithRetry(page, "https://x/", o);
  assert.equal(resp?.status(), 200);
  assert.equal(calls.length, 2);
  assert.equal(state.pauses, 1);
  assert.equal(state.warns.length, 1);
});

test("si falla dos veces lanza network (un solo reintento)", async () => {
  const { page, calls } = fakePage([aborted()]);
  const { o } = opts();
  await assert.rejects(
    gotoWithRetry(page, "https://x/", o),
    (e) => e instanceof BankSyncError && e.code === "network",
  );
  assert.equal(calls.length, 2);
});

test("no reintenta errores no transitorios", async () => {
  const boom = new Error("net::ERR_NAME_NOT_RESOLVED");
  const { page, calls } = fakePage([boom, 200]);
  const { o, state } = opts();
  await assert.rejects(gotoWithRetry(page, "https://x/", o), (e) => e === boom);
  assert.equal(calls.length, 1);
  assert.equal(state.pauses, 0);
});

test("reintenta ante HTTP 5xx y devuelve el 5xx final sin lanzar", async () => {
  const { page, calls } = fakePage([522]);
  const resp = await gotoWithRetry(page, "https://x/", opts().o);
  assert.equal(resp?.status(), 522);
  assert.equal(calls.length, 2);
  const ok = fakePage([503, 200]);
  assert.equal((await gotoWithRetry(ok.page, "https://x/", opts().o))?.status(), 200);
});

test("no reintenta 403 ni 200", async () => {
  const { page, calls } = fakePage([403, 200]);
  assert.equal((await gotoWithRetry(page, "https://x/", opts().o))?.status(), 403);
  assert.equal(calls.length, 1);
});

test("retries: 0 no reintenta", async () => {
  const { page, calls } = fakePage([aborted(), 200]);
  await assert.rejects(
    gotoWithRetry(page, "https://x/", { ...opts().o, retries: 0 }),
    (e) => e instanceof BankSyncError && e.code === "network",
  );
  assert.equal(calls.length, 1);
});
