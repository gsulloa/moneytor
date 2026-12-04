import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findParamCollisions } from "../../core/args.ts";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { ExternalAccount, ExternalMovement, ProviderContext } from "../../core/provider.ts";
import { PROVIDERS } from "../../core/registry.ts";
import type { FetchLike } from "./client.ts";
import { createWiseProvider } from "./index.ts";

const RANGE = { from: "2026-10-01", to: "2026-10-31" };
const NOW = new Date("2026-11-07T12:00:00.000Z");
// Synthetic marker used only by the injected mock fetch implementation.
const TOKEN = "test-token";
const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/wise/fixtures/${name}`, "utf8"));

// Par de claves descartable: se genera aquí y el PEM vive en un directorio temporal borrado al final.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const dir = mkdtempSync(join(tmpdir(), "wise-sca-"));
const keyPath = join(dir, "private.pem");
writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));
after(() => rmSync(dir, { recursive: true, force: true }));

function makeCtx() {
  const logs: string[] = [];
  const saves: { name: string; data: unknown }[] = [];
  const secrets: string[] = [];
  const push = (m: string) => void logs.push(m);
  const ctx = {
    providerId: "wise",
    range: RANGE,
    headful: false,
    connected: false,
    includePending: false,
    log: { info: push, warn: push, error: push, debug: push },
    capture: {
      enabled: true,
      save: async (name: string, data: unknown) => void saves.push({ name, data }),
    },
    secret: (...v: string[]) => void secrets.push(...v),
    browser: async () => {
      throw new Error("sin navegador");
    },
    humanPause: async () => {},
    waitForHuman: async () => {
      throw new Error("sin 2FA manual");
    },
  } as ProviderContext;
  return { ctx, logs, saves, secrets };
}

function makeFetch() {
  const stats = { unsigned: 0, signed: 0, total: 0 };
  let n = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    stats.total++;
    const u = new URL(url);
    const h = (k: string) => init.headers[k];
    assert.equal(h("Authorization"), `Bearer ${TOKEN}`);
    if (u.pathname === "/v2/profiles") return Response.json(fx("profiles.json"));
    if (u.pathname === "/v4/profiles/14575282/balances") return Response.json(fx("balances.json"));
    if (/^\/v1\/profiles\/14575282\/balance-statements\/\d+\/statement\.json$/.test(u.pathname)) {
      const sig = h("X-Signature");
      if (!sig) {
        stats.unsigned++;
        return new Response("{}", { status: 403, headers: { "x-2fa-approval": `ott-${++n}` } });
      }
      const ott = h("x-2fa-approval") ?? "";
      const ok = verify("sha256", Buffer.from(ott, "ascii"), publicKey, Buffer.from(sig, "base64"));
      if (!ok) return new Response("{}", { status: 403 });
      stats.signed++;
      const cur = (u.searchParams.get("currency") ?? "").toLowerCase();
      return Response.json(fx(`statement-${cur}.json`));
    }
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, stats };
}

const provider = (fetchImpl: FetchLike, env: Record<string, string | undefined> = {}) =>
  createWiseProvider({ fetchImpl, env, now: () => NOW, sleep: async () => {} });

async function runFlow() {
  const { fetchImpl, stats } = makeFetch();
  const p = provider(fetchImpl);
  const c = makeCtx();
  await p.login(c.ctx, { mode: "api", token: TOKEN, privateKey: keyPath, profile: undefined });
  const accounts = await p.listAccounts(c.ctx);
  const moves = new Map<string, ExternalMovement[]>();
  for (const a of accounts.filter((x) => ["EUR", "CLP", "USD"].includes(x.currency))) {
    moves.set(a.currency, await p.fetchMovements(c.ctx, a, RANGE));
  }
  return { accounts, moves, stats, ...c };
}

function buildItems(accounts: ExternalAccount[], moves: Map<string, ExternalMovement[]>) {
  const items: { account: LinkedAccount; movement: ExternalMovement }[] = [];
  for (const cur of ["EUR", "CLP", "USD"]) {
    const ext = accounts.find((a) => a.currency === cur) as ExternalAccount;
    const account: LinkedAccount = {
      externalRef: ext.ref,
      accountId: `wise-${cur.toLowerCase()}`,
      accountName: `Wise ${cur}`,
      currency: cur,
      external: ext,
    };
    for (const movement of moves.get(cur) ?? []) items.push({ account, movement });
  }
  const bchExt: ExternalAccount = {
    ref: "bancochile:cc-1234",
    name: "Banco de Chile",
    kind: "checking",
    currency: "CLP",
  };
  items.push({
    account: {
      externalRef: bchExt.ref,
      accountId: "bch",
      accountName: "Banco de Chile",
      currency: "CLP",
      external: bchExt,
    },
    movement: {
      externalId: "bch-1",
      date: "2026-10-04",
      amountMinor: BigInt(100000),
      direction: "out",
      description: "TRANSFERENCIA A WISE",
      status: "posted",
    },
  });
  return items;
}

const categorize = () => ({ via: "respaldo" as const, categoryId: null, name: "Por categorizar" as const });
const plan = (items: ReturnType<typeof buildItems>, existing: Set<string> = new Set()) =>
  planSync({
    range: RANGE,
    includePending: false,
    items,
    existingExternalKeys: existing,
    windowTxs: [],
    categorize: categorize as never,
  });

test("el registry carga el proveedor wise", async () => {
  const loader = PROVIDERS.wise;
  assert.ok(loader);
  const p = (await loader())();
  assert.equal(p.id, "wise");
  assert.equal(p.usesBrowser, false);
  assert.deepEqual(findParamCollisions(p.params), []);
});

test("flujo completo con SCA y planificación", async () => {
  const f = await runFlow();
  assert.equal(f.accounts.length, 4);
  const items = buildItems(f.accounts, f.moves);
  const result = plan(items);
  assert.deepEqual(result.counts, {
    create: 7,
    link: 0,
    transfer: 2,
    convert: 0,
    skipExisting: 0,
    skipPending: 0,
    skipInstallment: 0,
    adopted: 0,
    review: 0,
  });
  const conv = result.transfers.find((t) => t.out.accountId === "wise-eur");
  assert.ok(conv);
  assert.equal(conv.out.amountMinor, 10052);
  assert.equal(conv.out.externalId, "BALANCE-1234567");
  assert.equal(conv.in.accountId, "wise-clp");
  assert.equal(conv.in.amountMinor, 104000);
  assert.equal(conv.in.externalId, "BALANCE-1234567");
  assert.equal(conv.occurredAt, "2026-10-12");
  assert.ok(conv.note?.includes("INCLUYE COMISION 0.52 EUR"));
  const load = result.transfers.find((t) => t.out.accountId === "bch");
  assert.ok(load);
  assert.equal(load.out.amountMinor, 100000);
  assert.equal(load.in.accountId, "wise-clp");
  assert.equal(load.in.externalId, "DEPOSIT-777001");
  assert.deepEqual(
    result.creates.map((c) => c.externalId).sort(),
    [
      "CARD-249100",
      "CARD-249281",
      "CARD-249281:REFUND:2026-10-14T09:00:00.000Z",
      "TRANSFER-555001",
      "CARD-249300",
      "CARD-249310",
      "INTEREST-1001",
    ].sort(),
  );
  assert.equal(f.stats.unsigned, 3);
  assert.equal(f.stats.signed, 3);
});

test("el plan es idempotente con los ids ya escritos", async () => {
  const f = await runFlow();
  const items = buildItems(f.accounts, f.moves);
  const existing = new Set(items.map((i) => `${i.account.accountId}|${i.movement.externalId}`));
  const result = plan(items, existing);
  assert.equal(result.counts.skipExisting, 11);
  assert.equal(result.counts.create, 0);
  assert.equal(result.counts.transfer, 0);
});

test("sin clave y con SCA falla con instrucciones", async () => {
  const { fetchImpl } = makeFetch();
  const p = provider(fetchImpl);
  const c = makeCtx();
  await p.login(c.ctx, { mode: "api", token: TOKEN, privateKey: undefined, profile: undefined });
  const eur = (await p.listAccounts(c.ctx)).find((a) => a.currency === "EUR") as ExternalAccount;
  await assert.rejects(
    () => p.fetchMovements(c.ctx, eur, RANGE),
    (e) => e instanceof BankSyncError && e.code === "config" && e.message.includes("openssl genrsa"),
  );
});

test("no se filtran token ni PII en logs ni capturas", async () => {
  const f = await runFlow();
  assert.ok(!f.logs.join("\n").includes(TOKEN));
  const dump = JSON.stringify(f.saves);
  assert.ok(!dump.includes(TOKEN));
  for (const k of ["address", "dateOfBirth", "senderAccount"]) assert.ok(!dump.includes(k), k);
  const names = new Set(f.saves.map((s) => s.name));
  for (const n of ["profiles", "balances", "statement-eur", "statement-clp", "statement-usd"]) {
    assert.ok(names.has(n), n);
  }
});

test("WISE_API_BASE_URL remota se rechaza sin llamar a fetch", async () => {
  const { fetchImpl, stats } = makeFetch();
  const p = provider(fetchImpl, { WISE_API_BASE_URL: "https://evil.example.com" });
  await assert.rejects(
    () => p.login(makeCtx().ctx, { mode: "api", token: TOKEN }),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
  assert.equal(stats.total, 0);
});

test("--private-key inexistente es config", async () => {
  const { fetchImpl } = makeFetch();
  const p = provider(fetchImpl);
  await assert.rejects(
    () => p.login(makeCtx().ctx, { mode: "api", token: TOKEN, privateKey: join(dir, "no-existe.pem") }),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
});

test("expone --mode y el token ya no es obligatorio", () => {
  const p = provider(makeFetch().fetchImpl);
  assert.ok(p.params.some((x) => x.flag === "--mode"));
  const token = p.params.find((x) => x.flag === "--token");
  assert.ok(token);
  assert.equal(token.required, false);
  assert.equal(token.secret, true);
  assert.equal(token.prompt, undefined);
});

test("--mode api sin token y sin TTY es config", async () => {
  const p = createWiseProvider({ fetchImpl: makeFetch().fetchImpl, env: {}, isTty: false });
  await assert.rejects(
    () => p.login(makeCtx().ctx, { mode: "api" }),
    (e) => e instanceof BankSyncError && e.code === "config" && e.message.includes("--mode api"),
  );
});

test("--mode api sin token y con TTY lo pide oculto", async () => {
  const p = createWiseProvider({
    fetchImpl: makeFetch().fetchImpl,
    env: {},
    now: () => NOW,
    sleep: async () => {},
    isTty: true,
    promptToken: async () => TOKEN,
  });
  const c = makeCtx();
  await p.login(c.ctx, { mode: "api" });
  assert.ok(c.secrets.includes(TOKEN));
});

test("--mode inválido es config", async () => {
  const p = provider(makeFetch().fetchImpl);
  await assert.rejects(
    () => p.login(makeCtx().ctx, { mode: "nope" }),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
});

test("el modo por defecto es navegador", async () => {
  const p = provider(makeFetch().fetchImpl);
  await assert.rejects(() => p.login(makeCtx().ctx, {}), /sin navegador/);
});
