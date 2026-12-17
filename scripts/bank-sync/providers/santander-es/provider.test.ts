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
  SAN_MENU_ACCOUNTS_BUTTON,
  SAN_MENU_ACCOUNTS_ITEM,
  SAN_MORE_LINK_NAME,
  SAN_MSG,
  SAN_NEVER_CLICK,
  SAN_ORIGIN,
} from "./config.ts";
import { createSantanderEsProvider } from "./index.ts";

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
    realDir?: string;
  } = {},
) {
  const mode = opts.mode ?? "connect";
  const navClicks: string[] = [];
  const typed: string[] = [];
  const diags: { meta: Record<string, unknown> }[] = [];
  const humans: { timeoutMs?: number }[] = [];
  let gotos = 0;
  let itemClicks = 0;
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
      current =
        opts.loggedIn === false ? SAN_HOME_URL : `${SAN_ORIGIN}/oneweb/global-position`;
      return null;
    },
    waitForURL: async () => {},
    waitForResponse: (pred: Waiter["pred"]) =>
      opts.dataBlocked
        ? Promise.reject(new Error("Timeout"))
        : new Promise((resolve) => waiters.push({ pred, resolve })),
    locator: () => ({ innerText: async () => "texto" }),
    screenshot: async () => new Uint8Array([1]),
    fill: async (v: string) => typed.push(v),
    type: async (v: string) => typed.push(v),
    press: async (v: string) => typed.push(v),
    keyboard: {
      type: async (v: string) => typed.push(v),
      press: async (v: string) => typed.push(v),
    },
    getByRole: (role: string, o: { name: string; exact: boolean }) => {
      if (role === "link") {
        return {
          count: async () => 1,
          first: () => ({
            click: async () => {
              clicked.push(o.name);
              emit(`${txPath}?_offset=abc123`.replace(SAN_ORIGIN, ""), fx("transactions-p2.json"));
            },
          }),
        };
      }
      return {
        isVisible: async () => false,
        click: async () => {
          navClicks.push(`${role}:${o.name}`);
          if (role !== "menuitem") return;
          itemClicks++;
          current = `${SAN_ORIGIN}/oneweb/accounts`;
          if (opts.dataBlocked) return;
          emit("/oneweb/api/v1/gp", opts.gp ?? fx("gp.json"));
          emit(`/oneweb/api/v1/retail_accounts/${IBAN}`, fx("account.json"));
          emit(txPath, opts.p1 ?? fx("transactions-p1.json"));
        },
      };
    },
  };
  // el offset va en la query: la respuesta fake la parsea con URL
  const captured: unknown[] = [];
  const logs: string[] = [];
  let browserCalls = 0;
  const ctx = {
    connected: mode === "connect",
    launchedChrome: mode === "launch",
    waitForHuman: async (o: { timeoutMs?: number }) => {
      humans.push({ timeoutMs: o.timeoutMs });
      current = `${SAN_ORIGIN}/oneweb/global-position`;
    },
    diagnostics: {
      save: async (i: { meta: Record<string, unknown> }) => {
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
  const provider = createSantanderEsProvider({ pause: async () => {} });
  return {
    provider,
    ctx,
    clicked,
    navClicks,
    typed,
    diags,
    humans,
    captured,
    logs,
    browserCalls: () => browserCalls,
    gotos: () => gotos,
    itemClicks: () => itemClicks,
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
  assert.deepEqual(s.clicked, [SAN_MORE_LINK_NAME]);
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
  assert.ok(s.clicked.every((n) => n === SAN_MORE_LINK_NAME));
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

test("llega a Cuentas por el menú", async () => {
  const s = setup();
  await s.provider.login(s.ctx, {});
  assert.deepEqual(s.navClicks, [
    `button:${SAN_MENU_ACCOUNTS_BUTTON}`,
    `menuitem:${SAN_MENU_ACCOUNTS_ITEM}`,
  ]);
  assert.equal(s.gotos(), 1);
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
      e instanceof BankSyncError && e.code === "antibot" && e.message === SAN_MSG.antibotLaunch,
  );
  assert.equal(s.diags.length, 1);
  assert.equal(s.diags[0].meta.step, "data");
  assert.equal(s.diags[0].meta.gotGp, false);
  assert.equal(s.diags[0].meta.launchedChrome, true);
  assert.equal(s.gotos(), 1);
  assert.equal(s.itemClicks(), 1);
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

test("nunca tipea", async () => {
  for (const mode of ["launch", "connect"] as const) {
    const s = setup({ mode });
    await run(s, RANGE);
    assert.deepEqual(s.typed, [], mode);
  }
});

test("solo se clica lo permitido", async () => {
  const s = setup({ mode: "launch" });
  await run(s, RANGE);
  const allowed: string[] = [SAN_MENU_ACCOUNTS_BUTTON, SAN_MENU_ACCOUNTS_ITEM, SAN_MORE_LINK_NAME];
  const names = [...s.navClicks.map((c) => c.split(":").slice(1).join(":")), ...s.clicked];
  assert.ok(names.length >= 3);
  assert.ok(names.every((n) => allowed.includes(n)));
  assert.ok(names.every((n) => !(SAN_NEVER_CLICK as readonly string[]).includes(n)));
});
