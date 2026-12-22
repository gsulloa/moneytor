import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BankSyncError } from "../core/errors.ts";
import { install, resume, status, uninstall } from "./commands.ts";
import type { CommandDeps, InstallOptions } from "./commands.ts";
import { readConfig, writeConfig } from "./config.ts";
import { emptyState, providerState, readState, setPause, writeState } from "./state.ts";
import { createFakeChromium, createFakeRunner, tmpDir } from "./test-helpers.ts";

function setup(over: Partial<CommandDeps> = {}) {
  const dir = tmpDir();
  const repoRoot = join(dir, "repo");
  const home = join(dir, "home");
  mkdirSync(join(repoRoot, "scripts/bank-sync"), { recursive: true });
  mkdirSync(join(repoRoot, "node_modules/tsx/dist"), { recursive: true });
  writeFileSync(join(repoRoot, "scripts/bank-sync/cli.ts"), "");
  writeFileSync(join(repoRoot, "node_modules/tsx/dist/cli.mjs"), "");
  const lines: string[] = [];
  const runner = createFakeRunner();
  const deps: CommandDeps = {
    repoRoot,
    home,
    uid: 501,
    nodePath: "/usr/local/bin/node",
    platform: "darwin",
    runner,
    ask: async () => "",
    isTty: false,
    out: (l) => lines.push(l),
    now: () => new Date("2026-11-10T08:00:00"),
    isAlive: () => true,
    chromium: createFakeChromium(join(home, ".bank-sync", "ms-playwright")),
    ...over,
  };
  const paths = {
    plist: join(home, "Library/LaunchAgents/cl.moneytor.bank-sync.plist"),
    config: join(repoRoot, ".bank-sync/schedule.json"),
    state: join(repoRoot, ".bank-sync/state.json"),
  };
  return { deps, lines, runner, paths };
}
const opts = (o: Partial<InstallOptions> = {}): InstallOptions => ({
  email: "a@b.cl",
  at: null,
  providers: null,
  keepDays: null,
  headful: [],
  headless: [],
  onceDaily: null,
  dryRun: false,
  ...o,
});
const rejectsUsage = (p: Promise<unknown>) =>
  assert.rejects(p, (e) => e instanceof BankSyncError && e.code === "usage");

test("install --dry-run: sin efectos y sin interactive", async () => {
  const { deps, lines, runner, paths } = setup({ platform: "linux" });
  const code = await install(opts({ dryRun: true }), deps);
  assert.equal(code, 0);
  assert.equal(existsSync(paths.plist), false);
  assert.equal(existsSync(paths.config), false);
  const text = lines.join("\n");
  assert.ok(text.includes("<key>Label</key>"));
  assert.ok(text.includes("/bin/launchctl bootstrap gui/501"));
  assert.ok(text.includes("add-generic-password -U -s moneytor.bank-sync.bancochile -a password"));
  assert.equal(runner.interactives.length, 0);
  assert.equal(runner.runs.length, 0);
});

test("install --dry-run con Chromium faltante: muestra el comando y no instala", async () => {
  const { deps, lines, runner } = setup({
    platform: "linux",
    chromium: createFakeChromium("/h/.bank-sync/ms-playwright", false),
  });
  assert.equal(await install(opts({ dryRun: true }), deps), 0);
  const text = lines.join("\n");
  assert.equal(runner.interactives.length, 0);
  assert.equal(runner.runs.length, 0);
  assert.ok(text.includes("PLAYWRIGHT_BROWSERS_PATH=/h/.bank-sync/ms-playwright"));
  assert.ok(text.includes("install chromium"));
  assert.ok(text.includes("<key>PLAYWRIGHT_BROWSERS_PATH</key>"));
});

test("install real con Chromium faltante: un intento con la ruta estable", async () => {
  const browsersPath = join(tmpDir(), "browsers");
  const fake = createFakeChromium(browsersPath, false);
  const runner = createFakeRunner();
  const orig = runner.interactive;
  runner.interactive = async (c) => {
    fake.present = true;
    return orig(c);
  };
  const { deps, lines, paths } = setup({ chromium: fake, runner });
  await install(opts(), deps);
  assert.equal(runner.interactives.length, 1);
  assert.equal(runner.interactives[0].cmd, "/usr/bin/env");
  assert.equal(runner.interactives[0].args[0], `PLAYWRIGHT_BROWSERS_PATH=${browsersPath}`);
  assert.ok(lines.join("\n").includes("Chromium reinstalado (v1254)"));
  assert.equal(statSync(browsersPath).mode & 0o777, 0o700);
  assert.ok(readFileSync(paths.plist, "utf8").includes("PLAYWRIGHT_BROWSERS_PATH"));
});

test("install real: si la instalación de Chromium falla, avisa y sigue", async () => {
  const fake = createFakeChromium(join(tmpDir(), "browsers"), false);
  const runner = createFakeRunner();
  runner.interactive = async (c) => {
    runner.interactives.push(c);
    return 1;
  };
  const { deps, lines } = setup({ chromium: fake, runner });
  assert.equal(await install(opts(), deps), 0);
  const text = lines.join("\n");
  assert.ok(text.includes("Aviso: No se pudo reinstalar Chromium"));
  assert.ok(text.includes("Agenda instalada"));
  assert.equal(runner.interactives.length, 1);
});

test("install real con fake runner", async () => {
  const { deps, runner, paths, lines } = setup();
  await install(opts(), deps);
  assert.equal(statSync(paths.plist).mode & 0o777, 0o644);
  assert.equal(statSync(paths.config).mode & 0o777, 0o600);
  const verbs = runner.runs.map((c) => c.args[0]);
  assert.deepEqual(verbs, [
    ...Array<string>(7).fill("find-generic-password"),
    "bootout",
    "enable",
    "bootstrap",
  ]);
  assert.equal(runner.interactives.length, 0);
  assert.equal(readConfig(paths.config)?.email, "a@b.cl");
  assert.ok(lines.join("\n").includes("Agenda instalada"));
  assert.ok(lines.join("\n").includes("Próxima corrida: hoy a las 09:30"));
});

test("install: bootstrap fallido lanza config", async () => {
  const { deps } = setup({
    runner: createFakeRunner((c) => (c.args[0] === "bootstrap" ? { code: 5, stderr: "boom" } : {})),
  });
  await assert.rejects(
    install(opts(), deps),
    (e) => e instanceof BankSyncError && e.code === "config" && e.message.includes("(5)"),
  );
});

test("install con TTY: guarda credenciales y despausa", async () => {
  const { deps, runner, paths } = setup({ isTty: true, ask: async () => "s" });
  writeState(paths.state, setPause(emptyState(), "bancochile", { since: "x", code: "auth" }));
  await install(opts(), deps);
  assert.equal(runner.interactives.length, 7);
  for (const c of runner.interactives) assert.equal(c.args.at(-1), "-w");
  assert.equal(providerState(readState(paths.state), "bancochile").paused, null);
});

test("install: errores de uso", async () => {
  await rejectsUsage(install(opts({ email: null }), setup().deps));
  await rejectsUsage(install(opts({ at: "25:00" }), setup().deps));
  await rejectsUsage(install(opts(), setup({ platform: "linux" }).deps));
});

test("install reutiliza la config previa", async () => {
  const { deps, paths } = setup();
  await install(opts({ at: "07:00", providers: ["falabella"], keepDays: 7 }), deps);
  await install(opts({ email: null }), deps);
  const c = readConfig(paths.config);
  assert.deepEqual(c?.times, ["07:00"]);
  assert.deepEqual(c?.providers, ["falabella"]);
  assert.equal(c?.keepDays, 7);
});

test("uninstall", async () => {
  const { deps, runner, paths } = setup();
  await install(opts(), deps);
  writeState(paths.state, emptyState());
  runner.runs.length = 0;
  await uninstall({ forgetCredentials: false, dryRun: false }, deps);
  assert.equal(runner.runs[0].args[0], "bootout");
  assert.equal(existsSync(paths.plist), false);
  assert.equal(existsSync(paths.config), false);
  assert.equal(existsSync(paths.state), false);
  assert.equal(runner.runs.filter((c) => c.args[0] === "delete-generic-password").length, 0);
});

test("uninstall --forget-credentials borra las 7 credenciales", async () => {
  const { deps, runner } = setup();
  await uninstall({ forgetCredentials: true, dryRun: false }, deps);
  assert.equal(runner.runs.filter((c) => c.args[0] === "delete-generic-password").length, 7);
});

test("status", async () => {
  const none = setup();
  assert.equal(await status(none.deps), 0);
  assert.ok(none.lines.join("\n").includes("Agenda no instalada"));

  const { deps, lines, paths } = setup({
    runner: createFakeRunner((c) =>
      c.args[0] === "print" ? { stdout: "\tstate = not running\n\truns = 2\n\tlast exit code = 0\n" } : {},
    ),
  });
  writeConfig(paths.config, {
    version: 1,
    email: "a@b.cl",
    providers: ["bancochile", "falabella"],
    times: ["09:30", "21:00"],
    keepDays: 14,
    nodePath: "/no/existe/node",
    tsxCli: "/x",
    installedAt: "2026-11-10T00:00:00.000Z",
  });
  writeState(paths.state, setPause(emptyState(), "bancochile", { since: "2026-11-09T10:00:00Z", code: "auth" }));
  await status(deps);
  const text = lines.join("\n");
  assert.ok(text.includes("Próxima corrida"));
  assert.ok(text.includes("Pausado"));
  assert.ok(text.includes("resume bancochile"));
  assert.ok(text.includes("ATENCIÓN: node no existe"));
  assert.ok(text.includes("Cargado en launchd: sí"));
  assert.ok(text.includes("Chromium (Playwright): presente"));
});

test("status avisa si falta Chromium", async () => {
  const { deps, lines, paths } = setup({
    chromium: createFakeChromium("/h/.bank-sync/ms-playwright", false),
  });
  writeConfig(paths.config, {
    version: 1,
    email: "a@b.cl",
    providers: ["bancochile"],
    times: ["09:30"],
    keepDays: 14,
    nodePath: process.execPath,
    tsxCli: "/x",
    installedAt: "2026-11-10T00:00:00.000Z",
  });
  await status(deps);
  assert.ok(lines.join("\n").includes("ATENCIÓN: falta Chromium"));
});

test("resume limpia la pausa", async () => {
  const { deps, lines, paths } = setup();
  writeState(paths.state, setPause(emptyState(), "bancochile", { since: "x", code: "blocked" }));
  await resume("bancochile", deps);
  assert.equal(providerState(readState(paths.state), "bancochile").paused, null);
  assert.ok(lines.at(-1)?.includes("reanudado"));
  await resume("bancochile", deps);
  assert.equal(lines.at(-1), "No estaba pausado.");
});

test("install: modos por defecto, overrides y persistencia", async () => {
  const a = setup();
  await install(opts(), a.deps);
  assert.deepEqual(readConfig(a.paths.config)?.modes, {});
  assert.equal(readConfig(a.paths.config)?.modesVersion, 2);
  await install(opts({ headful: ["bancochile"], headless: ["falabella"] }), a.deps);
  assert.deepEqual(readConfig(a.paths.config)?.modes, { falabella: "headless" });
  // se conservan al reinstalar sin flags
  await install(opts({ email: null }), a.deps);
  assert.deepEqual(readConfig(a.paths.config)?.modes, { falabella: "headless" });
  await install(opts({ headless: ["bancochile"] }), a.deps);
  assert.deepEqual(readConfig(a.paths.config)?.modes, { bancochile: "headless", falabella: "headless" });
});

test("install migra el schedule.json de #63", async () => {
  const a = setup();
  await install(opts(), a.deps);
  const cfg = readConfig(a.paths.config);
  assert.ok(cfg);
  const { modesVersion: _v, ...rest } = cfg;
  writeConfig(a.paths.config, { ...rest, modes: { bancochile: "headless", falabella: "headful" } });
  a.lines.length = 0;
  await status(a.deps);
  assert.equal(a.lines.join("\n").split("Navegador: con ventana (headful)").length - 1, 2);
  await install(opts({ email: null }), a.deps);
  assert.deepEqual(readConfig(a.paths.config)?.modes, {});
  assert.equal(readConfig(a.paths.config)?.modesVersion, 2);
});

test("install --dry-run imprime los modos efectivos y no escribe", async () => {
  const { deps, lines, paths } = setup();
  await install(opts({ dryRun: true }), deps);
  const text = lines.join("\n");
  assert.ok(text.includes("Banco Falabella: con ventana"));
  assert.ok(text.includes("Banco de Chile: con ventana"));
  assert.equal(existsSync(paths.config), false);
});

test("status muestra el modo de cada banco", async () => {
  const { deps, lines } = setup();
  await install(opts({ headless: ["bancochile"] }), deps);
  lines.length = 0;
  await status(deps);
  const text = lines.join("\n");
  assert.ok(text.includes("Navegador: con ventana (headful)"));
  assert.ok(text.includes("Navegador: sin ventana (headless)"));
});

test("install: wise sin Llavero y una vez al día por defecto", async () => {
  const asked: string[] = [];
  const { deps, lines, runner, paths } = setup({
    isTty: true,
    ask: async (q) => {
      asked.push(q);
      return "";
    },
  });
  await install(opts({ providers: ["wise"] }), deps);
  assert.equal(asked.length, 0);
  assert.equal(runner.interactives.length, 0);
  assert.ok(!runner.runs.some((r) => r.args.includes("add-generic-password")));
  assert.deepEqual(readConfig(paths.config)?.onceDaily, ["wise"]);
  const text = lines.join("\n");
  assert.ok(text.includes("Una vez al día: Wise"));
  assert.ok(text.includes("--launch-chrome --link"));
});

test("install sin --providers no agrega wise", async () => {
  const { deps, paths } = setup();
  await install(opts(), deps);
  assert.deepEqual(readConfig(paths.config)?.providers, ["bancochile", "falabella", "santander-es"]);
});

test("install: --once-daily none conserva [] y se reutiliza el previo", async () => {
  const { deps, paths } = setup();
  await install(opts({ providers: ["wise"], onceDaily: [] }), deps);
  assert.deepEqual(readConfig(paths.config)?.onceDaily, []);
  await install(opts({ email: null }), deps);
  assert.deepEqual(readConfig(paths.config)?.onceDaily, []);
  await install(opts({ email: null, onceDaily: ["wise"] }), deps);
  assert.deepEqual(readConfig(paths.config)?.onceDaily, ["wise"]);
});

test("status con wise: una vez al día y sin Llavero", async () => {
  const { deps, lines, runner, paths } = setup();
  writeConfig(paths.config, {
    version: 1,
    email: "a@b.cl",
    providers: ["wise"],
    times: ["09:30"],
    keepDays: 14,
    nodePath: process.execPath,
    tsxCli: "/x",
    installedAt: "2026-11-10T00:00:00.000Z",
  });
  await status(deps);
  const text = lines.join("\n");
  assert.ok(text.includes("Una vez al día: sí"));
  assert.ok(text.includes("no usa"));
  assert.ok(!runner.runs.some((r) => r.args.includes("find-generic-password")));
});
