import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EMPTY_COUNTS, formatEvent } from "../core/events.ts";
import { acquireLock } from "../core/lock.ts";
import type { ScheduleConfig } from "./config.ts";
import type { Notification } from "./notify.ts";
import { childArgs, runScheduled, skipOnceDaily } from "./run.ts";
import type { ScheduledRunDeps } from "./run.ts";
import { emptyState, providerState, readState, setPause, writeState } from "./state.ts";
import { createFakeChromium, createFakeRunner, createFakeSpawner, tmpDir } from "./test-helpers.ts";
import type { ChildSpec } from "./system.ts";

const config: ScheduleConfig = {
  version: 1,
  email: "a@b.cl",
  providers: ["bancochile", "falabella"],
  times: ["09:30", "21:00"],
  keepDays: 14,
  nodePath: "/fake/node",
  tsxCli: "/fake/tsx/cli.mjs",
  installedAt: "2026-11-10T12:00:00.000Z",
};

const resultEvent = (provider: "bancochile" | "falabella") =>
  formatEvent({
    v: 1,
    type: "result",
    provider,
    summary: {
      committed: true,
      counts: EMPTY_COUNTS,
      written: null,
      reviewFingerprints: [],
      unlinkedAccounts: 0,
      missingLinked: [],
      warnings: [],
    },
  });

function setup(over: Partial<ScheduledRunDeps> = {}) {
  const dir = tmpDir();
  const notes: Notification[] = [];
  const order: string[] = [];
  const chromium = createFakeChromium(join(dir, "browsers"));
  const base: ScheduledRunDeps = {
    repoRoot: dir,
    home: dir,
    config,
    runner: createFakeRunner((c) => {
      const account = c.args[4];
      return { stdout: account === "rut" ? "12345678-9\n" : "s3cr3t!\n" };
    }),
    spawnChild: createFakeSpawner(() => ({})),
    notify: async (n) => {
      notes.push(n);
      order.push(`notify:${n.message}`);
    },
    now: () => new Date("2026-11-10T12:30:00.000Z"),
    pid: 4242,
    isAlive: () => true,
    env: { NODE_ENV: "test" },
    randomToken: () => "tok-1",
    clock: () => "09:30:00",
    chromium,
    ...over,
  };
  return { dir, notes, order, deps: base, chromium };
}

const providerOf = (s: ChildSpec) => s.args[2];
const logOf = (dir: string) => {
  const logs = join(dir, ".bank-sync", "logs");
  const f = readdirSync(logs).find((n) => /^\d{4}-\d{2}-\d{2}\.log$/.test(n));
  return readFileSync(join(logs, f as string), "utf8");
};

test("orden y continuidad: auth en el primero no detiene al segundo", async () => {
  const spawner = createFakeSpawner((spec, i) =>
    i === 0 ? { exitCode: 10 } : (spec.onStderrLine(resultEvent("falabella")), { exitCode: 0 }),
  );
  const { dir, deps } = setup({ spawnChild: spawner });
  const code = await runScheduled("scheduled", deps);
  assert.equal(code, 1);
  assert.deepEqual(spawner.calls.map(providerOf), ["bancochile", "falabella"]);
  const state = readState(join(dir, ".bank-sync", "state.json"));
  assert.equal(providerState(state, "bancochile").paused?.code, "auth");
  assert.equal(providerState(state, "falabella").paused, null);
  assert.equal(providerState(state, "falabella").lastRun?.code, "ok");
  assert.equal(state.lastRun?.trigger, "scheduled");
});

test("pausa: la segunda corrida no lanza el hijo pausado", async () => {
  const first = createFakeSpawner((_s, i) => (i === 0 ? { exitCode: 10 } : {}));
  const s1 = setup({ spawnChild: first });
  await runScheduled("scheduled", s1.deps);

  const second = createFakeSpawner(() => ({}));
  const notes: Notification[] = [];
  await runScheduled("scheduled", {
    ...s1.deps,
    spawnChild: second,
    notify: async (n) => void notes.push(n),
  });
  assert.deepEqual(second.calls.map(providerOf), ["falabella"]);
  assert.equal(notes.filter((n) => n.title.includes("Banco de Chile")).length, 0);
  assert.ok(logOf(s1.dir).includes("Pausado desde"));
});

test("credenciales faltantes: no se lanza el hijo y se notifica", async () => {
  const spawner = createFakeSpawner(() => ({}));
  const { notes, deps } = setup({
    spawnChild: spawner,
    runner: createFakeRunner((c) =>
      c.args[2] === "moneytor.bank-sync.falabella" && c.args[4] === "password"
        ? { code: 44 }
        : { stdout: "valor-largo\n" },
    ),
  });
  await runScheduled("scheduled", deps);
  assert.deepEqual(spawner.calls.map(providerOf), ["bancochile"]);
  assert.ok(notes.some((n) => n.message.startsWith("Faltan credenciales en el Llavero")));
});

test("env aislado y args del hijo", async () => {
  const spawner = createFakeSpawner(() => ({}));
  const { deps } = setup({
    spawnChild: spawner,
    env: {
      NODE_ENV: "test",
      FALABELLA_PASSWORD: "x",
      FALABELLA_RUT: "y",
      PATH: "/bin",
      BANCOCHILE_PASSWORD: "viejo",
    },
  });
  await runScheduled("scheduled", deps);
  const first = spawner.calls[0];
  assert.equal(first.command, "/fake/node");
  assert.equal(first.env.BANCOCHILE_PASSWORD, "s3cr3t!");
  assert.equal(first.env.FALABELLA_PASSWORD, undefined);
  assert.equal(first.env.FALABELLA_RUT, undefined);
  assert.equal(first.env.BANK_SYNC_LOCK_TOKEN, "tok-1");
  assert.equal(first.env.PATH, "/bin");
  assert.equal(first.args[0], "/fake/tsx/cli.mjs");
  for (const f of ["--commit", "--save-session", "--json-events"]) assert.ok(first.args.includes(f));
  const second = spawner.calls[1];
  assert.equal(second.env.BANCOCHILE_PASSWORD, undefined);
  assert.equal(second.env.FALABELLA_PASSWORD, "s3cr3t!");
});

test("el log muestra glosa y RUT tal cual pero oculta la clave", async () => {
  const spawner = createFakeSpawner((spec) => {
    spec.onStdoutLine("TRANSF. DE JUANA PEREZ SOTO rut 12.345.678-9 clave s3cr3t!");
    spec.onStderrLine("otra vez s3cr3t! y 12345678-9");
    return {};
  });
  const { dir, deps } = setup({ spawnChild: spawner });
  await runScheduled("scheduled", deps);
  const log = logOf(dir);
  assert.ok(log.includes("[bancochile]"));
  assert.ok(log.includes("JUANA PEREZ SOTO"));
  assert.ok(log.includes("12.345.678-9"));
  assert.ok(log.includes("12345678-9"));
  assert.ok(!log.includes("s3cr3t!"));
});

test("Mi Pass: la notificación sale antes de que el hijo termine", async () => {
  const { order, deps } = setup();
  deps.spawnChild = createFakeSpawner(async (spec, i) => {
    if (i === 0) {
      spec.onStderrLine(
        formatEvent({
          v: 1,
          type: "waiting_human",
          provider: "bancochile",
          kind: "second_factor",
          timeoutSec: 180,
        }),
      );
      await new Promise((r) => setTimeout(r, 10));
      order.push("exit");
    }
    return {};
  });
  await runScheduled("scheduled", deps);
  assert.equal(order[0], "notify:Aprueba el ingreso en Mi Pass en tu celular (tienes 3 min).");
  assert.equal(order[1], "exit");
});

test("lock tomado: no hay hijos ni notificaciones", async () => {
  const spawner = createFakeSpawner(() => ({}));
  const { dir, notes, deps } = setup({ spawnChild: spawner });
  acquireLock(
    join(dir, ".bank-sync", "run.lock"),
    { pid: 99, token: "otro", owner: "manual", startedAt: new Date().toISOString() },
    { isAlive: () => true },
  );
  const code = await runScheduled("scheduled", {
    ...deps,
    now: () => new Date(),
  });
  assert.equal(code, 0);
  assert.equal(spawner.calls.length, 0);
  assert.equal(notes.length, 0);
  assert.equal(readState(join(dir, ".bank-sync", "state.json")).lastRun?.skipped, "locked");
  assert.equal(existsSync(join(dir, ".bank-sync", "run.lock")), true);
});

test("lock liberado al terminar", async () => {
  const { dir, deps } = setup();
  await runScheduled("run-now", deps);
  assert.equal(existsSync(join(dir, ".bank-sync", "run.lock")), false);
});

test("childArgs: --headful solo para los bancos configurados con ventana", () => {
  assert.ok(childArgs(config, "falabella").includes("--headful"));
  assert.ok(childArgs(config, "bancochile").includes("--headful"));
  const c: ScheduleConfig = { ...config, modesVersion: 2, modes: { bancochile: "headless" } };
  assert.ok(!childArgs(c, "bancochile").includes("--headful"));
  assert.ok(childArgs(c, "falabella").includes("--headful"));
  const legacy: ScheduleConfig = { ...config, modes: { bancochile: "headless", falabella: "headful" } };
  assert.ok(childArgs(legacy, "bancochile").includes("--headful"));
});

test("el hijo recibe --headful según el modo y antibot no pausa", async () => {
  const spawner = createFakeSpawner((spec) => (providerOf(spec) === "falabella" ? { exitCode: 15 } : { exitCode: 0 }));
  const { dir, deps, notes } = setup({ spawnChild: spawner });
  const code = await runScheduled("scheduled", deps);
  assert.equal(code, 1);
  const byProvider = Object.fromEntries(spawner.calls.map((c) => [providerOf(c), c.args]));
  assert.ok(byProvider.falabella?.includes("--headful"));
  assert.ok(byProvider.bancochile?.includes("--headful"));
  const st = readState(join(dir, ".bank-sync", "state.json"));
  assert.equal(providerState(st, "falabella").paused, null);
  assert.equal(providerState(st, "falabella").lastRun?.code, "antibot");
  assert.ok(notes.some((n) => n.message.includes("anti-bot")));
  // y una segunda corrida lo vuelve a intentar (no está pausado)
  await runScheduled("scheduled", { ...deps, randomToken: () => "tok-2" });
  assert.equal(spawner.calls.filter((c) => providerOf(c) === "falabella").length, 2);
});

test("la corrida programada rota los diagnósticos viejos y conserva los recientes", async () => {
  const { dir, deps } = setup({ spawnChild: createFakeSpawner(() => ({ exitCode: 0 })) });
  const diag = join(dir, ".bank-sync", "diagnostics");
  const old = join(diag, "falabella-20261001-093000-aviso");
  const recent = join(diag, "falabella-20261109-093000-aviso");
  mkdirSync(old, { recursive: true });
  mkdirSync(recent, { recursive: true });
  await runScheduled("scheduled", deps);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(recent), true);
  assert.match(logOf(dir), /Diagnósticos de más de 14 días borrados: 1/);
});

test("preflight: Chromium presente no lanza instalador", async () => {
  const spawner = createFakeSpawner((spec) => (spec.onStderrLine(resultEvent("falabella")), {}));
  const { deps } = setup({ spawnChild: spawner });
  await runScheduled("scheduled", deps);
  assert.equal(spawner.calls.length, 2);
  assert.ok(spawner.calls.every((c) => !c.args.includes("install")));
});

test("preflight: Chromium faltante se reinstala una vez y luego corren los bancos", async () => {
  const { dir, deps, chromium } = setup();
  chromium.present = false;
  const spawner = createFakeSpawner((spec) => {
    if (spec.args.includes("install")) {
      chromium.present = true;
      return { exitCode: 0 };
    }
    spec.onStderrLine(resultEvent("falabella"));
    return { exitCode: 0 };
  });
  const code = await runScheduled("scheduled", {
    ...deps,
    spawnChild: spawner,
    env: { NODE_ENV: "test", BANCOCHILE_RUT: "x", FALABELLA_PASSWORD: "y" },
  });
  assert.equal(code, 0);
  assert.equal(spawner.calls.length, 3);
  assert.deepEqual(spawner.calls[0].args, [join(dir, "node_modules/playwright/cli.js"), "install", "chromium"]);
  assert.equal(spawner.calls[0].env.PLAYWRIGHT_BROWSERS_PATH, join(dir, "browsers"));
  assert.equal(spawner.calls[0].timeoutMs, 5 * 60_000);
  assert.ok(Object.keys(spawner.calls[0].env).every((k) => !/^(BANCOCHILE|FALABELLA)_/.test(k)));
  assert.ok(logOf(dir).includes("Chromium reinstalado (v1254)"));
  assert.equal(existsSync(join(dir, "browsers")), true);
});

test("preflight: si la instalación falla, notifica, no corre bancos y sale con config", async () => {
  const { dir, deps, chromium, notes } = setup();
  chromium.present = false;
  const spawner = createFakeSpawner(() => ({ exitCode: 1 }));
  const code = await runScheduled("scheduled", { ...deps, spawnChild: spawner });
  assert.equal(code, 3);
  assert.equal(spawner.calls.length, 1);
  assert.equal(notes.filter((n) => n.message.includes("Chromium")).length, 1);
  const st = readState(join(dir, ".bank-sync", "state.json"));
  assert.equal(providerState(st, "bancochile").lastRun?.code, "config");
  assert.equal(providerState(st, "falabella").lastRun?.code, "config");
  assert.equal(existsSync(join(dir, ".bank-sync", "run.lock")), false);
});

test("preflight: todos pausados no verifica Chromium", async () => {
  const { dir, deps, chromium, notes } = setup();
  chromium.present = false;
  let st = emptyState();
  st = setPause(st, "bancochile", { since: "x", code: "auth" });
  st = setPause(st, "falabella", { since: "x", code: "auth" });
  writeState(join(dir, ".bank-sync", "state.json"), st);
  const spawner = createFakeSpawner(() => ({}));
  const code = await runScheduled("scheduled", { ...deps, spawnChild: spawner });
  assert.equal(code, 0);
  assert.equal(spawner.calls.length, 0);
  assert.equal(notes.filter((n) => n.message.includes("Chromium")).length, 0);
});

test("childArgs santander-es: --launch-chrome, sin --save-session ni --headful", () => {
  assert.deepEqual(childArgs(config, "santander-es"), [
    config.tsxCli,
    "scripts/bank-sync/cli.ts",
    "santander-es",
    "--email",
    config.email,
    "--commit",
    "--json-events",
    "--launch-chrome",
  ]);
});

test("childArgs wise: --launch-chrome en modo navegador", () => {
  assert.deepEqual(childArgs(config, "wise"), [
    config.tsxCli,
    "scripts/bank-sync/cli.ts",
    "wise",
    "--email",
    config.email,
    "--commit",
    "--json-events",
    "--launch-chrome",
    "--mode",
    "browser",
  ]);
});

test("wise: el hijo no hereda WISE_* y no se lee el Llavero", async () => {
  const spawner = createFakeSpawner(() => ({}));
  const runner = createFakeRunner();
  const { deps } = setup({
    spawnChild: spawner,
    runner,
    config: { ...config, providers: ["wise"] },
    env: { NODE_ENV: "test", WISE_MODE: "api", WISE_API_TOKEN: "x", PATH: "/bin" },
  });
  await runScheduled("scheduled", deps);
  const wise = spawner.calls.find((c) => providerOf(c) === "wise");
  assert.ok(wise);
  assert.equal(wise.env.WISE_MODE, undefined);
  assert.equal(wise.env.WISE_API_TOKEN, undefined);
  assert.equal(runner.runs.length, 0);
});

const okRun = (code: string, finishedAt: string) => ({
  at: finishedAt,
  finishedAt,
  trigger: "scheduled" as const,
  exitCode: 0,
  code,
  summary: "x",
});

async function runWiseWith(lastRun: ReturnType<typeof okRun>, over: Partial<ScheduleConfig> = {}) {
  const spawner = createFakeSpawner(() => ({}));
  const s = setup({
    spawnChild: spawner,
    config: { ...config, providers: ["wise"], ...over },
    now: () => new Date("2026-11-10T23:30:00.000Z"),
  });
  const statePath = join(s.dir, ".bank-sync", "state.json");
  mkdirSync(join(s.dir, ".bank-sync"), { recursive: true });
  writeState(statePath, {
    ...emptyState(),
    providers: { wise: { paused: null, lastRun, seenReviews: [] } },
  });
  const code = await runScheduled("scheduled", s.deps);
  return { spawner, code, state: readState(statePath), dir: s.dir };
}

test("una vez al día: salta si ya terminó ok hoy", async () => {
  const lastRun = okRun("ok", "2026-11-10T11:00:00.000Z");
  const r = await runWiseWith(lastRun);
  assert.equal(r.spawner.calls.length, 0);
  assert.equal(providerState(r.state, "wise").lastRun?.finishedAt, lastRun.finishedAt);
  assert.ok(logOf(r.dir).includes("una vez al día"));
  assert.equal(r.code, 0);
});

test("una vez al día: reintenta si falló", async () => {
  const r = await runWiseWith(okRun("second_factor", "2026-11-10T11:00:00.000Z"));
  assert.deepEqual(r.spawner.calls.map(providerOf), ["wise"]);
});

test("sin onceDaily en la lista no salta", async () => {
  const r = await runWiseWith(okRun("ok", "2026-11-10T11:00:00.000Z"), { onceDaily: [] });
  assert.deepEqual(r.spawner.calls.map(providerOf), ["wise"]);
});

test("skipOnceDaily: borde de día en Santiago y fecha inválida", () => {
  const c = { onceDaily: ["wise" as const] };
  // 02:30Z del 10-nov son las 23:30 del 9-nov en Santiago (UTC-3).
  const prev = { lastRun: okRun("ok", "2026-11-10T02:30:00.000Z") };
  assert.equal(skipOnceDaily(c, "wise", prev, "2026-11-10"), false);
  assert.equal(skipOnceDaily(c, "wise", prev, "2026-11-09"), true);
  assert.equal(skipOnceDaily(c, "wise", { lastRun: okRun("ok", "no-fecha") }, "2026-11-10"), false);
  assert.equal(skipOnceDaily(c, "bancochile", prev, "2026-11-09"), false);
  assert.equal(skipOnceDaily(c, "wise", { lastRun: null }, "2026-11-10"), false);
});
