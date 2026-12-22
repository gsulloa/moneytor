import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCapture } from "../../core/capture.ts";
import { createSecretScrubber } from "../../core/secrets.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import {
  SAN_HOME_URL,
  SAN_MORE_LINK,
  SAN_MSG,
  SAN_NEVER_CLICK,
  SAN_ORIGIN,
} from "./config.ts";
import { createSantanderEsProvider } from "./index.ts";
import type { SanLoginUi } from "./login.ts";
import type { SanTarget, SanUi } from "./session.ts";

const IBAN = "ES0000000000000000004242";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fx = (name: string): Json =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/santander-es/fixtures/${name}`, "utf8"));

type Handler = (r: unknown) => void;
type Waiter = { pred: (r: ReturnType<typeof fakeResponse>) => boolean; resolve: (r: unknown) => void };

function fakeResponse(path: string, body: unknown) {
  return {
    url: () => `${SAN_ORIGIN}${path}`,
    ok: () => true,
    status: () => 200,
    json: async () => body,
    request: () => ({ method: () => "GET" }),
  };
}

type Mode = "connect" | "launch" | "none";

function setup(
  opts: {
    mode?: Mode;
    loggedIn?: boolean;
    dataBlocked?: boolean;
    p1?: unknown;
    gp?: unknown;
    gpPath?: string;
    noTx?: boolean;
    layout?: "top" | "products" | "broken";
    promo?: "none" | "closable" | "stuck" | "user" | "late";
    realDir?: string;
    /** Dónde está el control de paginación (por defecto, link). */
    moreRole?: "link" | "button" | "none";
    creds?: boolean;
    /** Respuesta de la ficha de la cuenta (por defecto, la del fixture; null = no se emite). */
    account?: unknown;
  } = {},
) {
  const mode = opts.mode ?? "connect";
  const uiClicks: SanTarget[] = [];
  const events: string[] = [];
  const typed: string[] = [];
  const diags: {
    meta: Record<string, unknown>;
    extraAria?: Record<string, string>;
    html?: string;
  }[] = [];
  const humans: { timeoutMs?: number }[] = [];
  let userClosed = false;
  let navFailed = false;
  let gotos = 0;
  const handlers: Handler[] = [];
  const waiters: Waiter[] = [];
  const clicked: string[] = [];
  let current = "about:blank";
  const emit = (path: string, body: unknown) => {
    const r = fakeResponse(path, body);
    for (const h of handlers) h(r);
    for (const w of [...waiters]) {
      if (w.pred(r)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(r);
      }
    }
  };
  const txPath = `/oneweb/api/v1/retail_accounts/${IBAN}/transactions`;
  const layout = opts.layout ?? "top";
  const promo = opts.promo ?? "none";
  const navigate = () => {
    current = `${SAN_ORIGIN}/oneweb/accounts`;
    if (opts.dataBlocked) return;
    emit(opts.gpPath ?? "/oneweb/api/syst/v1/gp/", opts.gp ?? fx("gp.json"));
    if (opts.account !== null) emit(`/oneweb/api/v1/retail_accounts/${IBAN}`, opts.account ?? fx("account.json"));
    if (!opts.noTx) emit(txPath, opts.p1 ?? fx("transactions-p1.json"));
  };
  const navTarget: SanTarget = layout === "top" ? "topOption" : "productItem";
  const fakeUi: SanUi = {
    url: () => current,
    click: async (t) => {
      uiClicks.push(t);
      events.push(t);
      if (layout === "broken") {
        navFailed = true;
        return false;
      }
      const allowed: SanTarget[] =
        layout === "top" ? ["topTrigger", "topOption"] : ["productsGroup", "productItem"];
      if (!allowed.includes(t)) return false;
      if (t === navTarget) navigate();
      return true;
    },
    isVisible: async () => false,
    waitForAccounts: async () => current.includes("/oneweb/accounts"),
    promoVisible: async () =>
      promo === "stuck" || (promo === "user" && !userClosed) || (promo === "late" && navFailed),
    waitPromoVisible: async () => promo !== "none" && promo !== "late",
    waitPromoHidden: async () => promo === "closable",
    clickPromoClose: async () => {
      events.push("promoClose");
      return "clicked_corner" as const;
    },
    snapshot: async () => {},
    diagSnapshots: () => ({
      promoAria: "- dialog",
      promoHtml: "<div>x</div>",
      navAria: "- menu",
      promoClose: "clicked_corner" as const,
    }),
    installPromoHandler: async () => {
      events.push("install");
    },
    removePromoHandler: async () => {
      events.push("remove");
    },
    ariaSnapshot: async () => "- button",
    wait: async () => {},
  };
  const page = {
    on: (_e: string, h: Handler) => handlers.push(h),
    off: (_e: string, h: Handler) => {
      const i = handlers.indexOf(h);
      if (i >= 0) handlers.splice(i, 1);
    },
    url: () => current,
    goto: async (url: string) => {
      assert.equal(url, SAN_HOME_URL);
      gotos++;
      events.push("goto");
      current =
        opts.loggedIn === false ? SAN_HOME_URL : `${SAN_ORIGIN}/oneweb/global-position`;
      return null;
    },
    waitForURL: async () => {},
    waitForResponse: (pred: Waiter["pred"]) =>
      opts.dataBlocked || opts.noTx
        ? Promise.reject(new Error("Timeout"))
        : new Promise((resolve) => waiters.push({ pred, resolve })),
    locator: () => ({ innerText: async () => "texto", ariaSnapshot: async () => "- button" }),
    screenshot: async () => new Uint8Array([1]),
    fill: async (v: string) => typed.push(v),
    type: async (v: string) => typed.push(v),
    press: async (v: string) => typed.push(v),
    keyboard: {
      type: async (v: string) => typed.push(v),
      press: async (v: string) => typed.push(v),
    },
    getByRole: (role: string, o: { name: RegExp | string }) => {
      const moreRole = opts.moreRole ?? "link";
      if (role === "link" || role === "button") {
        const present = role === moreRole;
        return {
          count: async () => (present ? 1 : 0),
          first: () => ({
            click: async () => {
              clicked.push(String(o.name));
              emit(`${txPath}?_offset=abc123`.replace(SAN_ORIGIN, ""), fx("transactions-p2.json"));
            },
          }),
        };
      }
      return { isVisible: async () => false, click: async () => {} };
    },
  };
  // el offset va en la query: la respuesta fake la parsea con URL
  const captured: unknown[] = [];
  const logs: string[] = [];
  let browserCalls = 0;
  const ctx = {
    connected: mode === "connect",
    launchedChrome: mode === "launch",
    waitForHuman: async (o: { timeoutMs?: number; done?: () => Promise<boolean> }) => {
      humans.push({ timeoutMs: o.timeoutMs });
      if (o.done && promo === "user") userClosed = true;
      else current = `${SAN_ORIGIN}/oneweb/global-position`;
      if (o.done && !(await o.done())) throw new BankSyncError("second_factor", "vencida");
    },
    diagnostics: {
      save: async (i: {
        meta: Record<string, unknown>;
        extraAria?: Record<string, string>;
        html?: string;
      }) => {
        diags.push(i);
        return ".bank-sync/diagnostics/x";
      },
    },
    capture: {
      enabled: true,
      save: async (_n: string, d: unknown) => {
        captured.push(d);
      },
    },
    log: {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
    secret: () => {},
    browser: async () => {
      browserCalls++;
      return { page };
    },
  } as unknown as ProviderContext;
  if (opts.realDir) {
    const scrubber = createSecretScrubber();
    const c = ctx as unknown as { secret: unknown; capture: unknown };
    c.secret = (...v: string[]) => scrubber.addSecret(...v);
    c.capture = createCapture({
      dir: opts.realDir,
      providerId: "santander-es" as never,
      scrubber,
      log: { info() {}, warn() {}, error() {}, debug() {} } as never,
    });
  }
  const loginCalls: string[] = [];
  const fakeLoginUi: SanLoginUi = {
    findForm: async () => {
      loginCalls.push("findForm");
      return { docType: true, document: true, password: true, submit: true };
    },
    selectDocType: async () => {
      loginCalls.push("selectDocType");
      return true;
    },
    selectedDocType: async () => "NIF",
    typeInto: async (f) => {
      loginCalls.push(`typeInto:${f}`);
      return true;
    },
    submit: async () => {
      loginCalls.push("submit");
      return true;
    },
    loginMessages: async () => "",
    ariaSnapshot: async () => "- form",
    screenshot: async () => null,
    url: () => current,
  };
  const provider = createSantanderEsProvider({
    pause: async () => {},
    ui: () => fakeUi,
    loginUi: () => fakeLoginUi,
  });
  return {
    loginCalls,
    provider,
    ctx,
    clicked,
    uiClicks,
    events,
    typed,
    diags,
    humans,
    captured,
    logs,
    browserCalls: () => browserCalls,
    gotos: () => gotos,
  };
}

async function run(s: ReturnType<typeof setup>, range: { from: string; to: string }) {
  await s.provider.login(s.ctx, {});
  const accounts = await s.provider.listAccounts(s.ctx);
  const movements = await s.provider.fetchMovements(s.ctx, accounts[0], range);
  return { accounts, movements };
}

test("sin --connect ni --launch-chrome: config y sin abrir navegador", async () => {
  const s = setup({ mode: "none" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "config" &&
      e.message.includes("requiere --connect") &&
      e.message.includes("--launch-chrome"),
  );
  assert.equal(s.browserCalls(), 0);
});

test("flujo feliz: p1 + p2 con un clic y sin PII en capturas", async () => {
  const s = setup();
  const { accounts, movements } = await run(s, { from: "2026-09-01", to: "2026-10-31" });
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].ref, "santander-es:cc:4242");
  assert.equal(accounts[0].currency, "EUR");
  assert.equal(movements.length, 7);
  const out = movements.find((m) => m.amountMinor === BigInt(180000) && m.direction === "out");
  assert.equal(out?.date, "2026-10-30");
  assert.ok(movements.some((m) => m.date === "2026-09-30" && m.amountMinor === BigInt(29400)));
  assert.deepEqual(s.clicked, [String(SAN_MORE_LINK)]);
  const caps = JSON.stringify(s.captured);
  assert.ok(!caps.includes(IBAN));
  assert.ok(!caps.includes("Juana"));
  assert.ok(!s.logs.join("\n").includes(IBAN));
});

test("el rango no necesita la página 2: cero clics", async () => {
  const s = setup();
  const { movements } = await run(s, { from: "2026-10-27", to: "2026-10-31" });
  assert.equal(s.clicked.length, 0);
  assert.equal(movements.length, 4);
});

test("scaInfo no nulo: second_factor", async () => {
  const s = setup({ p1: { ...fx("transactions-p1.json"), scaInfo: {} } });
  await s.provider.login(s.ctx, {});
  const accounts = await s.provider.listAccounts(s.ctx);
  await assert.rejects(
    s.provider.fetchMovements(s.ctx, accounts[0], { from: "2026-09-01", to: "2026-10-31" }),
    (e) => e instanceof BankSyncError && e.code === "second_factor" && e.message === SAN_MSG.sca,
  );
});

test("tarjetas de crédito: aviso y solo la cuenta corriente", async () => {
  const gp = fx("gp.json");
  gp.creditAccounts.list = [{}];
  const s = setup({ gp });
  const { accounts } = await run(s, { from: "2026-10-27", to: "2026-10-31" });
  assert.equal(accounts.length, 1);
  assert.ok(s.logs.some((l) => l.includes("tarjeta(s) de crédito")));
});

test("solo se clica el link permitido", async () => {
  const s = setup();
  await run(s, { from: "2026-09-01", to: "2026-10-31" });
  assert.ok(s.clicked.every((n) => n === String(SAN_MORE_LINK)));
  assert.ok(s.clicked.every((n) => !(SAN_NEVER_CLICK as readonly string[]).includes(n)));
});

test("con captura real, el IBAN completo no llega a disco", async () => {
  const dir = mkdtempSync(join(tmpdir(), "san-cap-"));
  const s = setup({ realDir: dir });
  await run(s, { from: "2026-09-01", to: "2026-10-31" });
  const { readFileSync } = await import("node:fs");
  const runDirs = readdirSync(dir);
  assert.equal(runDirs.length, 1);
  const files = readdirSync(join(dir, runDirs[0]));
  assert.ok(files.some((f) => f.includes("transactions-1")));
  for (const f of files) {
    const body = readFileSync(join(dir, runDirs[0], f), "utf8");
    assert.ok(!body.includes(IBAN), f);
  }
});

test("llega a Cuentas por la barra superior", async () => {
  const s = setup();
  await s.provider.login(s.ctx, {});
  assert.deepEqual(s.uiClicks, ["topTrigger", "topOption"]);
  assert.equal(s.gotos(), 1);
});

test("llega desde «Tus productos»", async () => {
  const s = setup({ layout: "products" });
  await s.provider.login(s.ctx, {});
  assert.deepEqual(s.uiClicks, ["topTrigger", "productsGroup", "productItem"]);
});

test("launch: aviso que no se cierra ni a mano: paso modal sin navegar", async () => {
  const s = setup({ mode: "launch", promo: "stuck" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) =>
      e instanceof BankSyncError && e.code === "provider" && e.message.endsWith("Paso: modal."),
  );
  assert.deepEqual(s.uiClicks, []);
  assert.equal(s.humans.length, 1);
  assert.equal(s.humans[0].timeoutMs, 90000);
  assert.equal(s.diags[0].meta.step, "modal");
  assert.equal(s.diags[0].meta.promo, "still_visible");
  assert.equal(s.diags[0].meta.promoClose, "clicked_corner");
  assert.equal(s.diags[0].extraAria?.promo, "- dialog");
  assert.equal(s.diags[0].html, "<div>x</div>");
});

test("connect: aviso que no se cierra: provider/promoBlocked y sin diagnóstico", async () => {
  const s = setup({ mode: "connect", promo: "stuck" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.promoBlocked,
  );
  assert.equal(s.diags.length, 0);
  assert.deepEqual(s.uiClicks, []);
});

test("el usuario cierra el aviso y sigue", async () => {
  const s = setup({ mode: "launch", promo: "user" });
  const { movements } = await run(s, RANGE);
  assert.equal(movements.length, 7);
  assert.equal(s.humans.length, 1);
});

test("la ruta antigua de gp sigue funcionando", async () => {
  const s = setup({ gpPath: "/oneweb/api/v1/gp" });
  const { accounts } = await run(s, { from: "2026-10-27", to: "2026-10-31" });
  assert.equal(accounts.length, 1);
});

test("modal: handler antes de navegar, un cierre y se quita al final", async () => {
  const s = setup({ promo: "closable" });
  await run(s, { from: "2026-10-27", to: "2026-10-31" });
  assert.deepEqual(s.events.slice(0, 5), ["goto", "install", "promoClose", "topTrigger", "topOption"]);
  assert.equal(s.events[s.events.length - 1], "remove");
  assert.equal(s.events.filter((e) => e === "promoClose").length, 1);
});

const RANGE = { from: "2026-09-01", to: "2026-10-31" };

test("launch: sesión ya abierta, flujo feliz", async () => {
  const s = setup({ mode: "launch" });
  const { accounts, movements } = await run(s, RANGE);
  assert.equal(accounts.length, 1);
  assert.equal(movements.length, 7);
  assert.equal(s.humans.length, 0);
  assert.equal(s.diags.length, 0);
});

test("launch: sin sesión espera al humano y sigue", async () => {
  const s = setup({ mode: "launch", loggedIn: false });
  const { accounts, movements } = await run(s, RANGE);
  assert.equal(s.humans.length, 1);
  assert.equal(s.humans[0].timeoutMs, 180000);
  assert.equal(accounts.length, 1);
  assert.equal(movements.length, 7);
});

test("launch: sin datos tras el login: antibot, diagnóstico y sin reintentos", async () => {
  const s = setup({ mode: "launch", dataBlocked: true });
  await s.provider.login(s.ctx, {});
  await assert.rejects(
    s.provider.listAccounts(s.ctx),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "antibot" &&
      e.message.startsWith(SAN_MSG.antibotLaunch),
  );
  assert.equal(s.diags.length, 1);
  assert.equal(s.diags[0].meta.step, "gp");
  assert.equal(s.diags[0].meta.gotGp, false);
  assert.equal(s.diags[0].meta.launchedChrome, true);
  assert.equal(s.gotos(), 1);
  assert.equal(s.uiClicks.filter((t) => t === "topOption").length, 1);
});

test("launch: nav rota y aviso tardío: paso modal", async () => {
  const s = setup({ mode: "launch", layout: "broken", promo: "late" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) =>
      e instanceof BankSyncError && e.code === "provider" && e.message.endsWith("Paso: modal."),
  );
  assert.equal(s.diags[0].meta.step, "modal");
  assert.ok((s.diags[0].meta.navTrace as string[]).length > 0);
});

test("launch: nav rota sin modal: paso menu", async () => {
  const s = setup({ mode: "launch", layout: "broken" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message.endsWith("Paso: menu."),
  );
  assert.equal(s.diags[0].meta.step, "menu");
});

test("connect: nav rota es provider/navFailed y sin diagnóstico", async () => {
  const s = setup({ mode: "connect", layout: "broken" });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.navFailed,
  );
  assert.equal(s.diags.length, 0);
});

test("launch: sin datos, mensaje antibot termina en Paso: gp.", async () => {
  const s = setup({ mode: "launch", dataBlocked: true });
  await s.provider.login(s.ctx, {});
  await assert.rejects(
    s.provider.listAccounts(s.ctx),
    (e) => e instanceof BankSyncError && e.code === "antibot" && e.message.endsWith("Paso: gp."),
  );
});

test("gp con forma desconocida: la cuenta sale de las transacciones con aviso", async () => {
  const s = setup({ gp: { foo: 1 } });
  const { accounts, movements } = await run(s, RANGE);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].ref, "santander-es:cc:4242");
  assert.ok(s.logs.some((l) => l.includes("posición global no llegó o cambió de formato")));
  assert.equal(movements.length, 7);
});

test("launch: gp desconocido y sin transacciones: paso gp con gpKeys", async () => {
  const s = setup({ mode: "launch", gp: { foo: 1 }, noTx: true });
  await s.provider.login(s.ctx, {});
  await assert.rejects(
    s.provider.listAccounts(s.ctx),
    (e) => e instanceof BankSyncError && e.message.endsWith("Paso: gp."),
  );
  assert.equal(s.diags[0].meta.step, "gp");
  assert.deepEqual(s.diags[0].meta.gpKeys, ["foo"]);
});

test("el diagnóstico registra rutas posteriores a Cuentas sin IBAN", async () => {
  const s = setup({ mode: "launch", noTx: true });
  await s.provider.login(s.ctx, {});
  await assert.rejects(s.provider.listAccounts(s.ctx), (e) => e instanceof BankSyncError);
  const meta = s.diags[0].meta;
  assert.equal(meta.step, "transactions");
  const after = meta.apiResponsesAfterNav as string[];
  assert.ok(after.some((l) => l.includes("retail_accounts/:id")));
  assert.ok(!JSON.stringify(meta).includes(IBAN));
});

test("connect: sin datos sigue siendo provider/noData y sin diagnóstico", async () => {
  const s = setup({ mode: "connect", dataBlocked: true });
  await s.provider.login(s.ctx, {});
  await assert.rejects(
    s.provider.listAccounts(s.ctx),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.noData,
  );
  assert.equal(s.diags.length, 0);
});

test("nunca tipea (sin credenciales: sesión viva o login manual)", async () => {
  for (const [mode, loggedIn] of [
    ["launch", true],
    ["launch", false],
    ["connect", true],
  ] as const) {
    const s = setup({ mode, loggedIn });
    await run(s, RANGE);
    assert.deepEqual(s.typed, [], mode);
    assert.deepEqual(s.loginCalls, [], mode);
  }
});

const CREDS = { docType: "NIF", document: "00000000T", password: "clave-de-prueba" };

test("launch + sesión expirada + credenciales: login automático una vez, la página no recibe teclas", async () => {
  const s = setup({ mode: "launch", loggedIn: false });
  await s.provider.login(s.ctx, CREDS);
  assert.deepEqual(s.loginCalls, [
    "findForm",
    "selectDocType",
    "typeInto:document",
    "typeInto:password",
    "submit",
  ]);
  assert.deepEqual(s.typed, []);
  assert.equal(s.humans.length, 1);
  assert.ok(!s.logs.join("\n").includes(CREDS.password));
  assert.ok(!s.logs.join("\n").includes(CREDS.document));
});

test("launch + sesión viva + credenciales: no escribe nada", async () => {
  const s = setup({ mode: "launch", loggedIn: true });
  await s.provider.login(s.ctx, CREDS);
  assert.deepEqual(s.loginCalls, []);
});

test("connect + sesión expirada + credenciales: auth y no usa el login automático", async () => {
  const s = setup({ mode: "connect", loggedIn: false });
  await assert.rejects(
    s.provider.login(s.ctx, CREDS),
    (e) => e instanceof BankSyncError && e.code === "auth" && e.message === SAN_MSG.login,
  );
  assert.deepEqual(s.loginCalls, []);
});

test("el aviso que cerró el usuario deja el diagnóstico promo-not-closed y la corrida termina bien", async () => {
  const s = setup({ mode: "launch", promo: "user" });
  const { movements } = await run(s, RANGE);
  assert.equal(movements.length, 7);
  assert.equal(s.diags.length, 1);
  assert.equal(s.diags[0].meta.promoClose, "clicked_corner");
  assert.equal(s.diags[0].meta.promo, "closed_by_user");
});

test("paginación: sin link pero con _next: aviso, diagnóstico y warnings()", async () => {
  const s = setup({ moreRole: "none" });
  const { movements } = await run(s, RANGE);
  assert.equal(s.clicked.length, 0);
  assert.equal(s.diags.length, 1);
  assert.equal(s.diags[0].meta.stop, "no_link");
  assert.equal(s.provider.warnings?.().length, 1);
  assert.ok(s.logs.some((l) => l.includes("detención:")));
  assert.ok(s.logs.some((l) => l.includes("fuera del rango")));
  assert.ok(movements.length > 0);
});

test("paginación: el control puede ser un botón", async () => {
  const s = setup({ moreRole: "button" });
  await run(s, RANGE);
  assert.deepEqual(s.clicked, [String(SAN_MORE_LINK)]);
});

test("paginación: el banco no tiene más páginas: sin aviso en warnings()", async () => {
  const s = setup();
  await run(s, { from: "2026-01-01", to: "2026-10-31" });
  assert.deepEqual(s.provider.warnings?.(), []);
  assert.ok(s.logs.some((l) => l.includes("el banco no tiene más páginas")));
});

test("saldo desde la ficha de la cuenta", async () => {
  const s = setup();
  await run(s, RANGE);
  assert.deepEqual(s.provider.balances?.(), [
    { ref: "santander-es:cc:4242", report: { kind: "balance", balanceMinor: BigInt(10050) } },
  ]);
  assert.ok(!(s.provider.warnings?.() ?? []).some((w) => w.includes("saldo")));
});

test("sin ficha de la cuenta: saldo del último movimiento con fecha", async () => {
  const s = setup({ account: null });
  await run(s, RANGE);
  assert.deepEqual(s.provider.balances?.(), [
    {
      ref: "santander-es:cc:4242",
      asOf: "2026-10-30",
      report: { kind: "balance", balanceMinor: BigInt(10050) },
    },
  ]);
  assert.ok(!(s.provider.warnings?.() ?? []).some((w) => w.includes("saldo")));
});

test("sin saldo: aviso y la corrida sigue", async () => {
  const p1 = fx("transactions-p1.json");
  p1.transactionsDataList[0].transactionDetails.balanceResult = null;
  const s = setup({ account: null, p1 });
  const { movements } = await run(s, RANGE);
  assert.deepEqual(s.provider.balances?.(), []);
  const w = (s.provider.warnings?.() ?? []).join("\n");
  assert.ok(w.includes("no se pudo leer el saldo"));
  assert.ok(w.includes("··4242"));
  assert.ok(movements.length > 0);
});

test("solo se clica lo permitido", async () => {
  const s = setup({ mode: "launch" });
  await run(s, RANGE);
  const targets: SanTarget[] = ["topTrigger", "topOption", "topClose", "productsGroup", "productItem"];
  assert.ok(s.uiClicks.length >= 2);
  assert.ok(s.uiClicks.every((t) => targets.includes(t)));
  assert.deepEqual(s.clicked, [String(SAN_MORE_LINK)]);
  assert.ok(s.clicked.every((n) => !(SAN_NEVER_CLICK as readonly string[]).includes(n)));
});

test("el código no usa teclado ni «Lo quiero»", () => {
  for (const f of ["ui.ts", "session.ts", "index.ts", "promo.ts", "login.ts"]) {
    const src = readFileSync(`scripts/bank-sync/providers/santander-es/${f}`, "utf8");
    const bads = ["keyboard", ".press(", ".fill(", ".type(", "Lo quiero"];
    if (f === "ui.ts") {
      bads.push("localStorage", "sessionStorage", "document.cookie", "fetch(", "dispatchEvent", ".mouse.");
    }
    for (const bad of bads) {
      assert.ok(!src.includes(bad), `${f}: ${bad}`);
    }
  }
});

test("login-ui.ts solo escribe con pressSequentially y sin accesos prohibidos", () => {
  const src = readFileSync("scripts/bank-sync/providers/santander-es/login-ui.ts", "utf8");
  for (const bad of [
    "keyboard",
    ".press(",
    ".fill(",
    ".type(",
    "dispatchEvent",
    ".mouse.",
    "localStorage",
    "sessionStorage",
    "document.cookie",
    "fetch(",
    "Lo quiero",
  ]) {
    assert.ok(!src.includes(bad), bad);
  }
  assert.ok(src.includes("pressSequentially("));
});
