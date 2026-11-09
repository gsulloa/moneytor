import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCapture } from "../../core/capture.ts";
import { createRedactor } from "../../core/sanitize.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { SAN_ACCOUNTS_URL, SAN_MORE_LINK_NAME, SAN_MSG, SAN_NEVER_CLICK, SAN_ORIGIN } from "./config.ts";
import { createSantanderEsProvider } from "./index.ts";

const IBAN = "ES0000000000000000004242";
const HOLDER = "Juana Pérez Soto";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fx = (name: string): Json =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/santander-es/fixtures/${name}`, "utf8"));

type Handler = (r: unknown) => void;
type Waiter = { pred: (r: ReturnType<typeof fakeResponse>) => boolean; resolve: (r: unknown) => void };

function fakeResponse(path: string, body: unknown) {
  return {
    url: () => `${SAN_ORIGIN}${path}`,
    ok: () => true,
    json: async () => body,
    request: () => ({ method: () => "GET" }),
  };
}

function setup(opts: { connected?: boolean; p1?: unknown; gp?: unknown; realDir?: string } = {}) {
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
      assert.equal(url, SAN_ACCOUNTS_URL);
      current = url;
      emit("/oneweb/api/v1/gp", opts.gp ?? fx("gp.json"));
      emit(`/oneweb/api/v1/retail_accounts/${IBAN}`, fx("account.json"));
      emit(txPath, opts.p1 ?? fx("transactions-p1.json"));
      return null;
    },
    waitForURL: async () => {},
    waitForResponse: (pred: Waiter["pred"]) =>
      new Promise((resolve) => waiters.push({ pred, resolve })),
    getByRole: (_role: string, o: { name: string; exact: boolean }) => ({
      count: async () => 1,
      first: () => ({
        click: async () => {
          clicked.push(o.name);
          emit(`${txPath}?_offset=abc123`.replace(SAN_ORIGIN, ""), fx("transactions-p2.json"));
        },
      }),
    }),
  };
  // el offset va en la query: la respuesta fake la parsea con URL
  const redacted: string[] = [];
  const captured: unknown[] = [];
  const logs: string[] = [];
  let browserCalls = 0;
  const ctx = {
    connected: opts.connected ?? true,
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
    redact: (...v: string[]) => redacted.push(...v),
    browser: async () => {
      browserCalls++;
      return { page };
    },
  } as unknown as ProviderContext;
  if (opts.realDir) {
    const redactor = createRedactor();
    const c = ctx as unknown as { redact: unknown; capture: unknown };
    c.redact = (...v: string[]) => redactor.addPii(...v);
    c.capture = createCapture({
      dir: opts.realDir,
      providerId: "santander-es" as never,
      redactor,
      log: { info() {}, warn() {}, error() {}, debug() {} } as never,
    });
  }
  const provider = createSantanderEsProvider({ pause: async () => {} });
  return { provider, ctx, clicked, redacted, captured, logs, browserCalls: () => browserCalls };
}

async function run(s: ReturnType<typeof setup>, range: { from: string; to: string }) {
  await s.provider.login(s.ctx, {});
  const accounts = await s.provider.listAccounts(s.ctx);
  const movements = await s.provider.fetchMovements(s.ctx, accounts[0], range);
  return { accounts, movements };
}

test("sin --connect: config y sin abrir navegador", async () => {
  const s = setup({ connected: false });
  await assert.rejects(
    s.provider.login(s.ctx, {}),
    (e) => e instanceof BankSyncError && e.code === "config" && e.message.includes("requiere --connect"),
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
  assert.ok(s.redacted.includes(IBAN));
  assert.ok(s.redacted.includes(HOLDER));
  assert.ok(s.redacted.includes("JUAN EJEMPLO"));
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

test("con redactor y captura reales, los nombres de contraparte no llegan a disco", async () => {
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
    assert.ok(!/juan ejemplo/i.test(body), f);
    assert.ok(!body.includes(IBAN), f);
  }
});
