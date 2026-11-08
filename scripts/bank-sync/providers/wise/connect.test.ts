import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { classifyWiseConnectUrl, verifyWiseConnectedSession } from "./connect.ts";
import type { WiseConnectPage } from "./connect.ts";

test("classifyWiseConnectUrl", () => {
  assert.equal(classifyWiseConnectUrl("https://wise.com/home"), "logged_in");
  assert.equal(classifyWiseConnectUrl("https://wise.com/all-transactions?x=1"), "logged_in");
  assert.equal(classifyWiseConnectUrl("https://wise.com/login?redirect=/home"), "login");
  assert.equal(classifyWiseConnectUrl("https://evil.com/login"), "other");
  assert.equal(classifyWiseConnectUrl("nope"), "other");
});

function fake(target: string) {
  const infos: string[] = [];
  let current = "about:blank";
  const page = {
    url: () => current,
    goto: async () => {
      current = target;
      return null;
    },
    waitForURL: async () => {},
  } as unknown as WiseConnectPage;
  const noop = () => {};
  const ctx = {
    log: { info: (m: string) => infos.push(m), warn: noop, error: noop, debug: noop },
  } as unknown as ProviderContext;
  return { page, ctx, infos };
}

test("verifyWiseConnectedSession: logueado", async () => {
  const { page, ctx, infos } = fake("https://wise.com/home");
  await verifyWiseConnectedSession(ctx, page);
  assert.deepEqual(infos, ["Wise: sesión abierta en tu Chrome."]);
});

test("verifyWiseConnectedSession: login y desafío fallan con auth", async () => {
  const a = fake("https://wise.com/login");
  await assert.rejects(
    verifyWiseConnectedSession(a.ctx, a.page),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "auth" &&
      e.message.includes("Inicia sesión en Wise en ese Chrome y vuelve a correr"),
  );
  const b = fake("https://wise.com/challenge");
  await assert.rejects(
    verifyWiseConnectedSession(b.ctx, b.page),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
});
