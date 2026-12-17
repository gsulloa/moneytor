import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { SAN_MENU_ACCOUNTS_BUTTON, SAN_MENU_ACCOUNTS_ITEM, SAN_MSG } from "./config.ts";
import {
  classifySantanderUrl,
  isGlobalPosition,
  navigateToAccounts,
  verifySantanderSession,
} from "./session.ts";
import type { SanNavPage, SanSessionPage } from "./session.ts";

const O = "https://particulares.bancosantander.es";

test("classifySantanderUrl", () => {
  assert.equal(classifySantanderUrl(`${O}/oneweb/accounts`), "logged_in");
  assert.equal(classifySantanderUrl(`${O}/oneweb/global-position?x=1`), "logged_in");
  assert.equal(classifySantanderUrl(`${O}/oneweb/`), "login");
  assert.equal(classifySantanderUrl("https://evil.com/oneweb/accounts"), "other");
  assert.equal(classifySantanderUrl("nope"), "other");
});

test("isGlobalPosition", () => {
  assert.equal(isGlobalPosition(`${O}/oneweb/global-position/`), true);
  assert.equal(isGlobalPosition(`${O}/oneweb/global-position?x=1`), true);
  assert.equal(isGlobalPosition(`${O}/oneweb/accounts`), false);
  assert.equal(isGlobalPosition("https://evil.com/oneweb/global-position"), false);
  assert.equal(isGlobalPosition("nope"), false);
});

type Human = { message: string; timeoutMs?: number; kind?: string };

function fake(target: string, opts: { launched?: boolean; humanThrows?: boolean } = {}) {
  const infos: string[] = [];
  const humans: Human[] = [];
  let current = "about:blank";
  let gotos = 0;
  const page = {
    url: () => current,
    goto: async () => {
      gotos++;
      current = target;
      return null;
    },
    waitForURL: async () => {},
  } as unknown as SanSessionPage;
  const noop = () => {};
  const ctx = {
    launchedChrome: opts.launched === true,
    log: { info: (m: string) => infos.push(m), warn: noop, error: noop, debug: noop },
    waitForHuman: async (o: {
      message: string;
      timeoutMs?: number;
      kind?: string;
      done: () => Promise<boolean>;
    }) => {
      humans.push({ message: o.message, timeoutMs: o.timeoutMs, kind: o.kind });
      if (opts.humanThrows) throw new BankSyncError("second_factor", "vencida");
      current = `${O}/oneweb/global-position`;
      assert.equal(await o.done(), true);
    },
  } as unknown as ProviderContext;
  return { page, ctx, infos, humans, gotos: () => gotos };
}

test("verifySantanderSession: logueado", async () => {
  const { page, ctx, infos } = fake(`${O}/oneweb/global-position/`);
  await verifySantanderSession(ctx, page);
  assert.deepEqual(infos, ["Santander: sesión abierta en tu Chrome."]);
});

test("verifySantanderSession --connect: sin sesión, accounts o host ajeno fallan con auth", async () => {
  for (const target of [`${O}/oneweb/`, `${O}/oneweb/accounts`, "https://evil.com/oneweb/global-position"]) {
    const { page, ctx } = fake(target);
    await assert.rejects(
      verifySantanderSession(ctx, page),
      (e) => e instanceof BankSyncError && e.code === "auth" && e.message === SAN_MSG.login,
    );
  }
});

test("verifySantanderSession launch: logueado no espera al humano", async () => {
  const { page, ctx, infos, humans } = fake(`${O}/oneweb/global-position`, { launched: true });
  await verifySantanderSession(ctx, page);
  assert.equal(humans.length, 0);
  assert.deepEqual(infos, ["Santander: sesión abierta en el Chrome que abrió el script."]);
});

test("verifySantanderSession launch: sin sesión espera al humano", async () => {
  const { page, ctx, humans, infos } = fake(`${O}/oneweb/`, { launched: true });
  await verifySantanderSession(ctx, page);
  assert.deepEqual(humans, [{ message: SAN_MSG.loginLaunch, timeoutMs: 180_000, kind: "manual" }]);
  assert.equal(infos.length, 1);
});

test("verifySantanderSession launch: la espera vencida se propaga sin reintento", async () => {
  const f = fake(`${O}/oneweb/`, { launched: true, humanThrows: true });
  await assert.rejects(
    verifySantanderSession(f.ctx, f.page),
    (e) => e instanceof BankSyncError && e.code === "second_factor",
  );
  assert.equal(f.gotos(), 1);
});

function navFake(itemVisible: boolean) {
  const clicks: string[] = [];
  const page = {
    getByRole: (role: string, o: { name: string }) => ({
      isVisible: async () => role === "menuitem" && itemVisible,
      click: async () => {
        clicks.push(`${role}:${o.name}`);
      },
    }),
    waitForURL: async () => {},
  } as unknown as SanNavPage;
  return { page, clicks };
}

test("navigateToAccounts: submenú cerrado, clic en botón y luego en menuitem", async () => {
  const { page, clicks } = navFake(false);
  let pauses = 0;
  await navigateToAccounts(page, async () => {
    pauses++;
  });
  assert.deepEqual(clicks, [
    `button:${SAN_MENU_ACCOUNTS_BUTTON}`,
    `menuitem:${SAN_MENU_ACCOUNTS_ITEM}`,
  ]);
  assert.equal(pauses, 1);
});

test("navigateToAccounts: submenú abierto, solo menuitem", async () => {
  const { page, clicks } = navFake(true);
  await navigateToAccounts(page, async () => {});
  assert.deepEqual(clicks, [`menuitem:${SAN_MENU_ACCOUNTS_ITEM}`]);
});
