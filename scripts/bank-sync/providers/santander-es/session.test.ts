import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { SAN_MSG } from "./config.ts";
import {
  classifySantanderUrl,
  dismissPromoWith,
  isGlobalPosition,
  navigateToAccountsWith,
  SanNavFailure,
  verifySantanderSession,
} from "./session.ts";
import type { SanSessionPage, SanTarget, SanUi } from "./session.ts";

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

type FakeUiOpts = {
  visible?: SanTarget[];
  clickable?: SanTarget[];
  navigatesOn?: SanTarget | null;
  promo?: "none" | "closable" | "stuck";
  promoThrows?: boolean;
};

function fakeUi(opts: FakeUiOpts = {}) {
  const visible = new Set<SanTarget>(opts.visible ?? []);
  const clickable = new Set<SanTarget>(opts.clickable ?? []);
  const clicks: SanTarget[] = [];
  let promoClicks = 0;
  let atAccounts = false;
  const ui: SanUi = {
    url: () => "",
    click: async (t) => {
      clicks.push(t);
      if (!clickable.has(t)) return false;
      if (opts.navigatesOn === t) atAccounts = true;
      return true;
    },
    isVisible: async (t) => visible.has(t),
    waitForAccounts: async () => atAccounts,
    promoVisible: async () => (opts.promo ?? "none") !== "none",
    waitPromoVisible: async () => (opts.promo ?? "none") !== "none",
    waitPromoHidden: async () => opts.promo === "closable",
    clickPromoClose: async () => {
      promoClicks++;
      if (opts.promoThrows) throw new Error("boom");
      return true;
    },
    installPromoHandler: async () => {},
    removePromoHandler: async () => {},
    ariaSnapshot: async () => "",
  };
  return { ui, clicks, promoClicks: () => promoClicks };
}

function pauses() {
  let n = 0;
  return {
    pause: async () => {
      n++;
    },
    count: () => n,
  };
}

test("navigateToAccountsWith: barra superior completa", async () => {
  const f = fakeUi({ clickable: ["topTrigger", "topOption"], navigatesOn: "topOption" });
  const p = pauses();
  const r = await navigateToAccountsWith(f.ui, p.pause);
  assert.deepEqual(f.clicks, ["topTrigger", "topOption"]);
  assert.equal(r.route, "top");
  assert.equal(p.count(), 1);
});

test("navigateToAccountsWith: el disparador navega directo", async () => {
  const f = fakeUi({ clickable: ["topTrigger"], navigatesOn: "topTrigger" });
  const p = pauses();
  const r = await navigateToAccountsWith(f.ui, p.pause);
  assert.deepEqual(f.clicks, ["topTrigger"]);
  assert.equal(r.route, "top");
  assert.equal(p.count(), 0);
});

test("navigateToAccountsWith: falla el disparador y sigue por el menú lateral", async () => {
  const f = fakeUi({ clickable: ["sideMenu", "sideSection", "sideItem"], navigatesOn: "sideItem" });
  const r = await navigateToAccountsWith(f.ui, async () => {});
  assert.deepEqual(f.clicks, ["topTrigger", "sideMenu", "sideSection", "sideItem"]);
  assert.equal(r.route, "side");
});

test("navigateToAccountsWith: falla la opción y el item lateral ya está visible", async () => {
  const f = fakeUi({
    clickable: ["topTrigger", "sideItem"],
    visible: ["sideItem"],
    navigatesOn: "sideItem",
  });
  const r = await navigateToAccountsWith(f.ui, async () => {});
  assert.deepEqual(f.clicks, ["topTrigger", "topOption", "sideItem"]);
  assert.equal(r.route, "side");
});

test("navigateToAccountsWith: todo falla con SanNavFailure y sin repetir targets", async () => {
  const f = fakeUi();
  await assert.rejects(
    navigateToAccountsWith(f.ui, async () => {}),
    (e) =>
      e instanceof SanNavFailure &&
      e.trace.includes("top:topTrigger:fail") &&
      e.trace.includes("side:sideMenu:fail"),
  );
  assert.equal(new Set(f.clicks).size, f.clicks.length);
});

function logs() {
  const infos: string[] = [];
  const warns: string[] = [];
  const noop = () => {};
  return {
    infos,
    warns,
    log: { info: (m: string) => infos.push(m), warn: (m: string) => warns.push(m), error: noop, debug: noop },
  };
}

test("dismissPromoWith: sin modal no clica", async () => {
  const f = fakeUi({ promo: "none" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "none");
  assert.equal(f.promoClicks(), 0);
});

test("dismissPromoWith: modal cerrable, un clic", async () => {
  const f = fakeUi({ promo: "closable" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "closed");
  assert.equal(f.promoClicks(), 1);
  assert.equal(l.infos.length, 1);
});

test("dismissPromoWith: modal que no se cierra avisa una vez", async () => {
  const f = fakeUi({ promo: "stuck" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "still_visible");
  assert.equal(f.promoClicks(), 1);
  assert.deepEqual(l.warns, [SAN_MSG.promoStillVisible]);
});

test("dismissPromoWith: nunca lanza", async () => {
  const f = fakeUi({ promo: "closable", promoThrows: true });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "still_visible");
});
