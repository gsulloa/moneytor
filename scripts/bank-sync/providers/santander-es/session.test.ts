import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { SAN_MSG } from "./config.ts";
import { classifySantanderUrl, verifySantanderSession } from "./session.ts";
import type { SanSessionPage } from "./session.ts";

test("classifySantanderUrl", () => {
  const o = "https://particulares.bancosantander.es";
  assert.equal(classifySantanderUrl(`${o}/oneweb/accounts`), "logged_in");
  assert.equal(classifySantanderUrl(`${o}/oneweb/global-position?x=1`), "logged_in");
  assert.equal(classifySantanderUrl(`${o}/oneweb/`), "login");
  assert.equal(classifySantanderUrl("https://evil.com/oneweb/accounts"), "other");
  assert.equal(classifySantanderUrl("nope"), "other");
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
  } as unknown as SanSessionPage;
  const noop = () => {};
  const ctx = {
    log: { info: (m: string) => infos.push(m), warn: noop, error: noop, debug: noop },
  } as unknown as ProviderContext;
  return { page, ctx, infos };
}

test("verifySantanderSession: logueado", async () => {
  const { page, ctx, infos } = fake("https://particulares.bancosantander.es/oneweb/accounts");
  await verifySantanderSession(ctx, page);
  assert.deepEqual(infos, ["Santander: sesión abierta en tu Chrome."]);
});

test("verifySantanderSession: login y host ajeno fallan con auth", async () => {
  for (const target of [
    "https://particulares.bancosantander.es/oneweb/",
    "https://evil.com/oneweb/accounts",
  ]) {
    const { page, ctx } = fake(target);
    await assert.rejects(
      verifySantanderSession(ctx, page),
      (e) => e instanceof BankSyncError && e.code === "auth" && e.message === SAN_MSG.login,
    );
  }
});
