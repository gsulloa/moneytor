import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "./errors.ts";
import { classifyNavFailure, gotoWithRetry, isTransientNavError } from "./nav.ts";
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

const httpFail = () =>
  new Error("page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE at https://www.bancofalabella.cl/");

function emitterPage(steps: (Error | number)[], statuses: number[]) {
  const handlers = new Set<(r: never) => void>();
  let n = 0;
  const page: GotoPage = {
    on: (_e, fn) => void handlers.add(fn as never),
    off: (_e, fn) => void handlers.delete(fn as never),
    goto: async () => {
      const step = steps[Math.min(n, steps.length - 1)];
      const status = statuses[Math.min(n, statuses.length - 1)];
      n++;
      for (const h of handlers) {
        h({
          status: () => status,
          request: () => ({ isNavigationRequest: () => true, frame: () => ({ parentFrame: () => null }) }),
        } as never);
      }
      if (step instanceof Error) throw step;
      return { status: () => step };
    },
  };
  return { page, handlers, count: () => n };
}

test("ERR_HTTP_RESPONSE_CODE_FAILURE es transitorio y se reintenta una vez", async () => {
  assert.equal(isTransientNavError(httpFail()), true);
  const { page, calls } = fakePage([httpFail(), 200]);
  const { o, state } = opts();
  assert.equal((await gotoWithRetry(page, "https://x/", o))?.status(), 200);
  assert.equal(calls.length, 2);
  assert.equal(state.pauses, 1);
});

test("fallo HTTP final: 403 -> antibot, 522 -> maintenance, sin estado -> network", async () => {
  const a = emitterPage([httpFail()], [403]);
  await assert.rejects(
    gotoWithRetry(a.page, "https://x/", opts().o),
    (e) => e instanceof BankSyncError && e.code === "antibot",
  );
  assert.equal(a.count(), 2);
  assert.equal(a.handlers.size, 0);
  const m = emitterPage([httpFail()], [522]);
  await assert.rejects(
    gotoWithRetry(m.page, "https://x/", opts().o),
    (e) => e instanceof BankSyncError && e.code === "maintenance",
  );
  await assert.rejects(
    gotoWithRetry(fakePage([httpFail()]).page, "https://x/", opts().o),
    (e) => e instanceof BankSyncError && e.code === "network",
  );
});

test("classifyNavFailure", () => {
  assert.equal(classifyNavFailure(429, "X").code, "antibot");
  assert.equal(classifyNavFailure(503, "X").code, "maintenance");
  assert.equal(classifyNavFailure(404, "X").code, "network");
  assert.equal(classifyNavFailure(null, "X").code, "network");
});
