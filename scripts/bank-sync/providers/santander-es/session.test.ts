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
import type { PromoCloseResult, SanSessionPage, SanTarget, SanUi } from "./session.ts";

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
  promo?: "none" | "closable" | "stuck" | "user";
  promoThrows?: boolean;
  /** Los primeros N intentos de cierre devuelven no_overlay (el aviso entra con animación). */
  noOverlayFirst?: number;
};

function fakeUi(opts: FakeUiOpts = {}) {
  const visible = new Set<SanTarget>(opts.visible ?? []);
  const clickable = new Set<SanTarget>(opts.clickable ?? []);
  const clicks: SanTarget[] = [];
  const events: string[] = [];
  let promoClicks = 0;
  let atAccounts = false;
  let userClosed = false;
  const promo = opts.promo ?? "none";
  const ui: SanUi = {
    url: () => "",
    click: async (t) => {
      clicks.push(t);
      events.push(t);
      if (!clickable.has(t)) return false;
      if (opts.navigatesOn === t) atAccounts = true;
      return true;
    },
    isVisible: async (t) => visible.has(t),
    waitForAccounts: async () => atAccounts,
    promoVisible: async () => promo !== "none" && !userClosed,
    waitPromoVisible: async () => promo !== "none",
    waitPromoHidden: async () => promo === "closable",
    clickPromoClose: async (): Promise<PromoCloseResult> => {
      promoClicks++;
      events.push("promoClose");
      if (opts.promoThrows) throw new Error("boom");
      if (promoClicks <= (opts.noOverlayFirst ?? 0)) return "no_overlay";
      return "clicked_name";
    },
    snapshot: async (k) => {
      events.push(`snapshot:${k}`);
    },
    diagSnapshots: () => ({ promoAria: "", promoHtml: "", navAria: "", promoClose: null }),
    installPromoHandler: async () => {},
    removePromoHandler: async () => {},
    ariaSnapshot: async () => "",
    wait: async () => {},
  };
  return {
    ui,
    clicks,
    events,
    promoClicks: () => promoClicks,
    closeByUser: () => {
      userClosed = true;
    },
  };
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
  assert.ok(f.events.indexOf("snapshot:nav") < f.events.indexOf("topOption"));
  assert.ok(f.events.indexOf("snapshot:nav") > f.events.indexOf("topTrigger"));
});

test("navigateToAccountsWith: el disparador navega directo", async () => {
  const f = fakeUi({ clickable: ["topTrigger"], navigatesOn: "topTrigger" });
  const p = pauses();
  const r = await navigateToAccountsWith(f.ui, p.pause);
  assert.deepEqual(f.clicks, ["topTrigger"]);
  assert.equal(r.route, "top");
  assert.equal(p.count(), 0);
  assert.ok(!f.events.includes("snapshot:nav"));
});

test("navigateToAccountsWith: falla el disparador y sigue por «Tus productos»", async () => {
  const f = fakeUi({ clickable: ["productsGroup", "productItem"], navigatesOn: "productItem" });
  const r = await navigateToAccountsWith(f.ui, async () => {});
  assert.deepEqual(f.clicks, ["topTrigger", "productsGroup", "productItem"]);
  assert.equal(r.route, "products");
  assert.ok(!r.trace.some((t) => t.includes("topClose")));
});

test("navigateToAccountsWith: falla la opción, cierra el desplegable y el producto ya está visible", async () => {
  const f = fakeUi({
    clickable: ["topTrigger", "topClose", "productItem"],
    visible: ["topClose", "productItem"],
    navigatesOn: "productItem",
  });
  const r = await navigateToAccountsWith(f.ui, async () => {});
  assert.deepEqual(f.clicks, ["topTrigger", "topOption", "topClose", "productItem"]);
  assert.equal(r.route, "products");
  assert.ok(r.trace.includes("products:productsGroup:skip"));
});

test("navigateToAccountsWith: todo falla con SanNavFailure y sin repetir targets", async () => {
  const f = fakeUi();
  await assert.rejects(
    navigateToAccountsWith(f.ui, async () => {}),
    (e) =>
      e instanceof SanNavFailure &&
      e.trace.includes("top:topTrigger:fail") &&
      e.trace.includes("products:productsGroup:fail"),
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

test("dismissPromoWith: sin modal no clica ni toma snapshot", async () => {
  const f = fakeUi({ promo: "none" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "none");
  assert.equal(f.promoClicks(), 0);
  assert.ok(!f.events.includes("snapshot:promo"));
});

test("dismissPromoWith: modal cerrable, snapshot antes del clic", async () => {
  const f = fakeUi({ promo: "closable" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "closed");
  assert.equal(f.promoClicks(), 1);
  assert.equal(l.infos.length, 1);
  assert.ok(f.events.indexOf("snapshot:promo") < f.events.indexOf("promoClose"));
});

test("dismissPromoWith: atascado sin waitHuman avisa una vez", async () => {
  const f = fakeUi({ promo: "stuck" });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "still_visible");
  assert.equal(f.promoClicks(), 1);
  assert.deepEqual(l.warns, [SAN_MSG.promoStillVisible]);
});

test("dismissPromoWith: atascado, el usuario lo cierra", async () => {
  const f = fakeUi({ promo: "user" });
  const l = logs();
  const calls: { message: string; timeoutMs: number }[] = [];
  const r = await dismissPromoWith(f.ui, {
    log: l.log,
    waitHuman: async (message, done, timeoutMs) => {
      calls.push({ message, timeoutMs });
      f.closeByUser();
      assert.equal(await done(), true);
    },
  });
  assert.equal(r, "closed_by_user");
  assert.deepEqual(calls, [{ message: SAN_MSG.promoWaitHuman, timeoutMs: 90000 }]);
});

test("dismissPromoWith: la espera vence", async () => {
  const f = fakeUi({ promo: "user" });
  const l = logs();
  const r = await dismissPromoWith(f.ui, {
    log: l.log,
    waitHuman: async () => {
      throw new BankSyncError("second_factor", "vencida");
    },
  });
  assert.equal(r, "still_visible");
});

test("dismissPromoWith: nunca lanza", async () => {
  const f = fakeUi({ promo: "closable", promoThrows: true });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "still_visible");
});

test("dismissPromoWith: reintenta el cierre mientras el aviso termina de entrar", async () => {
  const f = fakeUi({ promo: "closable", noOverlayFirst: 2 });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log }), "closed");
  assert.equal(f.promoClicks(), 3);
});

test("dismissPromoWith: sin reintentos (retryMs 0) pide ayuda tras un solo intento", async () => {
  const f = fakeUi({ promo: "stuck", noOverlayFirst: 5 });
  const l = logs();
  assert.equal(await dismissPromoWith(f.ui, { log: l.log, retryMs: 0 }), "still_visible");
  assert.equal(f.promoClicks(), 1);
});
