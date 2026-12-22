// Subcomandos install / uninstall / status / resume. Todo efecto pasa por el runner inyectable.
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { BankSyncError } from "../core/errors.ts";
import { isLockStale, isPidAlive, readLock } from "../core/lock.ts";
import { effectiveModes, modeFor, modeOverrides, onceDailyFor, readConfig, writeConfig } from "./config.ts";
import type { ScheduleConfig } from "./config.ts";
import {
  DEFAULT_KEEP_DAYS,
  DEFAULT_ONCE_DAILY,
  DEFAULT_PROVIDERS,
  DEFAULT_TIMES,
  LAUNCH_CHROME_SCHEDULED,
  LAUNCHD_LABEL,
  SCHEDULABLE_PROVIDERS,
  SCHEDULE_LABELS,
  schedulePaths,
  SYNC_ENTRY,
  tsxCliPath,
} from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import { addArgs, CREDENTIAL_FIELDS, CREDENTIAL_SUMMARY, deleteArgs, findArgs, hasCredential } from "./keychain.ts";
import { checkChromium, describeChromium, ensureChromium, playwrightInstallCmd } from "./chromium.ts";
import type { ChromiumProbe } from "./chromium.ts";
import { bootoutCmd, bootstrapCmd, buildPlist, enableCmd, formatCmd, parseLaunchctlPrint, printCmd } from "./plist.ts";
import { providerState, readState, setPause, writeState } from "./state.ts";
import type { SystemRunner } from "./system.ts";
import { describeNextRun, formatTime, parseTimes } from "./times.ts";

export type CommandDeps = {
  repoRoot: string;
  home: string;
  uid: number;
  nodePath: string;
  platform: NodeJS.Platform;
  runner: SystemRunner; // real o printing (dry-run)
  ask: (q: string) => Promise<string>; // "" sin TTY
  isTty: boolean;
  out: (line: string) => void;
  now: () => Date;
  isAlive?: (pid: number) => boolean;
  /** Ruta absoluta de codex; null = no se encontró (se avisa); undefined = no aplica. */
  codexBin?: string | null;
  /** Chromium de Playwright en la ruta estable (#126). */
  chromium: ChromiumProbe;
};
export type InstallOptions = {
  email: string | null;
  at: string | null;
  providers: SchedulableProviderId[] | null;
  keepDays: number | null;
  /** Bancos que se fuerzan a headful / headless en este install (el resto conserva lo previo o el default). */
  headful: SchedulableProviderId[];
  headless: SchedulableProviderId[];
  /** Proveedores "una vez al día"; null = no se pasó (se conserva lo guardado o el default). */
  onceDaily: SchedulableProviderId[] | null;
  dryRun: boolean;
};

function usage(message: string): BankSyncError {
  return new BankSyncError("usage", message);
}

export async function install(o: InstallOptions, d: CommandDeps): Promise<number> {
  const { out, repoRoot } = d;
  const paths = schedulePaths(repoRoot, d.home);

  if (!o.dryRun && d.platform !== "darwin") {
    throw usage("pnpm bank-sync:schedule solo funciona en macOS (launchd).");
  }
  if (!existsSync(join(repoRoot, SYNC_ENTRY))) throw usage("Ejecuta desde la raíz del repo.");
  if (!existsSync(tsxCliPath(repoRoot))) {
    throw new BankSyncError("config", "Falta tsx: corre pnpm install.");
  }

  if (repoRoot.includes("/.claude/worktrees/")) {
    out(
      "Aviso: estás instalando desde un worktree; la agenda correrá este directorio. Instálala desde tu checkout principal.",
    );
  }
  if (!existsSync(join(repoRoot, ".env.local"))) {
    out("Aviso: no hay .env.local; las corridas fallarán sin DATABASE_URL.");
  }
  if (/\/\.nvm\/|\/fnm\/|\/\.volta\//.test(d.nodePath)) {
    out(
      `Aviso: node viene de un gestor de versiones (${d.nodePath}). Si cambias de versión, vuelve a correr install.`,
    );
  }

  const existing = readConfig(paths.config);
  const email = o.email ?? existing?.email ?? null;
  if (!email) throw usage("Falta --email <email>.");
  if (!z.email().safeParse(email).success) throw usage(`Email inválido: ${email}`);
  const times = parseTimes(o.at ?? existing?.times.join(",") ?? DEFAULT_TIMES);
  if (!times.ok) throw usage(times.error);
  const providers = o.providers ?? existing?.providers ?? [...DEFAULT_PROVIDERS];
  const onceDaily = o.onceDaily ?? existing?.onceDaily ?? [...DEFAULT_ONCE_DAILY];
  const keepDays = o.keepDays ?? existing?.keepDays ?? DEFAULT_KEEP_DAYS;

  const modes = effectiveModes(existing);
  for (const p of o.headful) modes[p] = "headful";
  for (const p of o.headless) modes[p] = "headless";

  // Credenciales en el Llavero.
  const updated: SchedulableProviderId[] = [];
  for (const p of providers) {
    const fields = CREDENTIAL_FIELDS[p];
    if (fields.length === 0) continue; // sin credenciales (Wise)
    const label = SCHEDULE_LABELS[p];
    if (o.dryRun) {
      for (const f of fields) {
        out(`(dry-run) se revisaría el Llavero: $ ${formatCmd(findArgs(p, f.account, false))}`);
        out(`(dry-run) si aceptas guardar: $ ${formatCmd(addArgs(p, f))}`);
      }
      continue;
    }
    const has = [];
    for (const f of fields) has.push(await hasCredential(d.runner, p, f.account));
    const all = has.every((h) => h === true);
    if (!d.isTty) {
      if (!all) {
        out(
          `Aviso: faltan credenciales de ${label} en el Llavero; corre install en una terminal para guardarlas.`,
        );
      }
      continue;
    }
    const answer = (
      await d.ask(
        `¿${all ? "Actualizar" : "Guardar"} ${CREDENTIAL_SUMMARY[p]} de ${label} en el Llavero? [${all ? "s/N" : "S/n"}] `,
      )
    )
      .trim()
      .toLowerCase();
    const accepted = all ? answer === "s" || answer === "si" || answer === "sí" : answer !== "n" && answer !== "no";
    if (!accepted) continue;
    let ok = true;
    for (const f of fields) {
      out(f.hint);
      const code = await d.runner.interactive(addArgs(p, f));
      if (code !== 0) {
        out(`Error: security no pudo guardar ${f.what} de ${label} (código ${code}).`);
        ok = false;
        break;
      }
    }
    if (ok) updated.push(p);
  }

  const config: ScheduleConfig = {
    version: 1,
    email,
    providers,
    times: times.times.map(formatTime),
    modes: modeOverrides(modes),
    modesVersion: 2,
    onceDaily,
    keepDays,
    nodePath: d.nodePath,
    tsxCli: tsxCliPath(repoRoot),
    installedAt: d.now().toISOString(),
  };
  const plist = buildPlist({
    label: LAUNCHD_LABEL,
    nodePath: d.nodePath,
    tsxCli: config.tsxCli,
    repoRoot,
    home: d.home,
    times: times.times,
    stdoutPath: paths.launchdOut,
    stderrPath: paths.launchdErr,
    codexBin: d.codexBin ?? null,
    browsersPath: d.chromium.browsersPath,
  });
  if (d.codexBin === null) {
    out(
      "Aviso: no se encontró codex en el PATH; las corridas programadas no generarán propuestas de categoría (ver docs/bank-sync.md).",
    );
  }

  const modesLine = `Modo del navegador: ${providers.map((p) => `${SCHEDULE_LABELS[p]}: ${LAUNCH_CHROME_SCHEDULED.includes(p) ? "con ventana (Google Chrome, --launch-chrome)" : modes[p] === "headful" ? "con ventana" : "sin ventana"}`).join(", ")}.`;

  const onceList = providers.filter((p) => onceDaily.includes(p));
  const onceLine =
    onceList.length > 0
      ? `Una vez al día: ${onceList.map((p) => SCHEDULE_LABELS[p]).join(", ")} (se salta si ya terminó bien hoy).`
      : null;

  if (o.dryRun) {
    out(modesLine);
    if (onceLine) out(onceLine);
    out(`--- ${paths.plist} ---`);
    out(plist.replace(/\n$/, ""));
    out(`--- ${paths.config} ---`);
    out(JSON.stringify(config, null, 2));
    const c = await checkChromium(d.chromium);
    if (c.present) {
      out(`(dry-run) Chromium presente en ${c.path}.`);
    } else if (c.path !== null) {
      out(
        `(dry-run) falta Chromium en ${c.path}; se instalaría: $ ${formatCmd(playwrightInstallCmd(d.nodePath, repoRoot, d.chromium.browsersPath))}`,
      );
    } else {
      out(`(dry-run) ${describeChromium(c)}`);
    }
    out("--- comandos ---");
    out(`$ ${formatCmd(bootoutCmd(d.uid))}`);
    out(`$ ${formatCmd(enableCmd(d.uid))}`);
    out(`$ ${formatCmd(bootstrapCmd(d.uid, paths.plist))}`);
    out("(dry-run) no se escribió nada.");
    return 0;
  }

  const chromium = await ensureChromium({
    probe: d.chromium,
    prepareDir: () => mkdirSync(d.chromium.browsersPath, { recursive: true, mode: 0o700 }),
    install: async () => {
      const code = await d.runner.interactive(
        playwrightInstallCmd(d.nodePath, repoRoot, d.chromium.browsersPath),
      );
      return code === 0 ? { ok: true } : { ok: false, detail: `código ${code}` };
    },
    log: out,
  });
  if (chromium.status === "failed") {
    out(`Aviso: ${chromium.message} La próxima corrida programada intentará instalarlo.`);
  }

  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
  writeConfig(paths.config, config);
  mkdirSync(dirname(paths.plist), { recursive: true });
  writeFileSync(paths.plist, plist, { mode: 0o644 });
  await d.runner.run(bootoutCmd(d.uid)); // si no estaba cargado, falla y se ignora
  await d.runner.run(enableCmd(d.uid));
  const r = await d.runner.run(bootstrapCmd(d.uid, paths.plist));
  if (r.code !== 0) {
    throw new BankSyncError("config", `launchctl bootstrap falló (${r.code}): ${r.stderr.trim()}`);
  }

  if (updated.length > 0 && existsSync(paths.state)) {
    let state = readState(paths.state);
    for (const p of updated) state = setPause(state, p, null);
    writeState(paths.state, state);
  }

  const now = d.now();
  out(
    `Agenda instalada: ${providers.map((p) => SCHEDULE_LABELS[p]).join(", ")}. Horarios: ${config.times.join(", ")}. Próxima corrida: ${describeNextRun(times.times, { hour: now.getHours(), minute: now.getMinutes() })}.`,
  );
  out(modesLine);
  if (onceLine) out(onceLine);
  out(`Navegador: ${d.chromium.browsersPath} (PLAYWRIGHT_BROWSERS_PATH).`);
  if (providers.some((p) => modes[p] === "headful")) {
    out(
      "Aviso: los bancos con ventana abren Chromium unos 60 s en cada horario; tu sesión de macOS debe estar activa (con la pantalla desbloqueada).",
    );
  }
  if (providers.includes("wise")) {
    out(
      `Wise: antes de la primera corrida programada, inicia sesión y enlaza tus cuentas con pnpm bank-sync wise --email ${email} --launch-chrome --link.`,
    );
  }
  out(
    "Logs: .bank-sync/logs/. Estado: pnpm bank-sync:schedule status. Probar ahora: pnpm bank-sync:schedule run-now.",
  );
  out("Opcional (despertar el Mac): sudo pmset repeat wakeorpoweron MTWRFSU 09:25:00");
  return 0;
}

export async function uninstall(
  o: { forgetCredentials: boolean; dryRun: boolean },
  d: CommandDeps,
): Promise<number> {
  const paths = schedulePaths(d.repoRoot, d.home);
  const isAlive = d.isAlive ?? isPidAlive;
  await d.runner.run(bootoutCmd(d.uid));
  if (o.dryRun) {
    d.out("(dry-run) no se borró nada.");
    return 0;
  }
  const remove = (path: string) => {
    if (existsSync(path)) unlinkSync(path);
  };
  remove(paths.plist);
  remove(paths.config);
  remove(paths.state);
  const lock = readLock(paths.lock);
  if (lock === null || isLockStale(lock, { isAlive, now: d.now })) {
    remove(paths.lock);
  } else {
    d.out(`Aviso: hay una corrida en curso (pid ${lock === "corrupt" ? "?" : lock.pid}); no se borró .bank-sync/run.lock.`);
  }
  if (o.forgetCredentials) {
    for (const p of SCHEDULABLE_PROVIDERS) {
      for (const f of CREDENTIAL_FIELDS[p]) await d.runner.run(deleteArgs(p, f.account)); // 44 se ignora
    }
    d.out("Credenciales borradas del Llavero.");
  } else {
    d.out(
      "Las credenciales siguen en el Llavero (servicios moneytor.bank-sync.*). Bórralas con --forget-credentials.",
    );
  }
  d.out("Agenda desinstalada.");
  d.out("Se conservan .bank-sync/logs/ y .bank-sync/sessions/ (las usan también las corridas manuales).");
  return 0;
}

export async function status(d: CommandDeps): Promise<number> {
  const paths = schedulePaths(d.repoRoot, d.home);
  const isAlive = d.isAlive ?? isPidAlive;
  const config = readConfig(paths.config);
  const lock = readLock(paths.lock);
  const lockLine =
    lock !== null && lock !== "corrupt" && !isLockStale(lock, { isAlive, now: d.now })
      ? `Corrida en curso (pid ${lock.pid}, ${lock.owner === "scheduled" ? "programada" : "manual"}).`
      : null;
  if (!config) {
    d.out("Agenda no instalada.");
    if (lockLine) d.out(lockLine);
    return 0;
  }
  const r = await d.runner.run(printCmd(d.uid));
  if (r.code === 0) {
    const info = parseLaunchctlPrint(r.stdout);
    d.out(
      `Cargado en launchd: sí (state ${info.state ?? "?"}, última salida ${info.lastExitCode ?? "?"}).`,
    );
  } else {
    d.out("Cargado en launchd: no. Corre pnpm bank-sync:schedule install.");
  }
  const parsed = parseTimes(config.times.join(","));
  const now = d.now();
  if (parsed.ok) {
    d.out(
      `Horarios: ${config.times.join(", ")}. Próxima corrida: ${describeNextRun(parsed.times, { hour: now.getHours(), minute: now.getMinutes() })}.`,
    );
  }
  d.out(`Email: ${config.email}`);
  if (!existsSync(config.nodePath)) d.out(`ATENCIÓN: node no existe en ${config.nodePath}: reinstala.`);
  d.out(describeChromium(await checkChromium(d.chromium)));
  if (lockLine) d.out(lockLine);

  const state = readState(paths.state);
  for (const p of config.providers) {
    const label = SCHEDULE_LABELS[p];
    const ps = providerState(state, p);
    d.out(`${label}:`);
    d.out(
      `  Navegador: ${LAUNCH_CHROME_SCHEDULED.includes(p) ? "con ventana (Google Chrome, --launch-chrome)" : modeFor(config, p) === "headful" ? "con ventana (headful)" : "sin ventana (headless)"}`,
    );
    if (onceDailyFor(config).includes(p)) d.out("  Una vez al día: sí");
    if (ps.lastRun) {
      const at = new Date(ps.lastRun.at);
      d.out(
        `  Última corrida: ${at.toLocaleString("es-CL")} · ${ps.lastRun.code} · ${ps.lastRun.summary}`,
      );
    } else {
      d.out("  Última corrida: nunca");
    }
    if (ps.paused) {
      d.out(`  Pausado desde ${ps.paused.since} (${ps.paused.code}).`);
      d.out(`  Corre a mano: pnpm bank-sync ${p} --email ${config.email} ${LAUNCH_CHROME_SCHEDULED.includes(p) ? "--launch-chrome" : "--headful --save-session"}`);
      d.out(`  Luego reanuda: pnpm bank-sync:schedule resume ${p}`);
    }
    if (CREDENTIAL_FIELDS[p].length === 0) {
      d.out("  Credenciales en el Llavero: no usa (inicias sesión en la ventana de Chrome)");
      continue;
    }
    const has = [];
    for (const f of CREDENTIAL_FIELDS[p]) has.push(await hasCredential(d.runner, p, f.account));
    d.out(
      `  Credenciales en el Llavero: ${has.every((h) => h === true) ? "sí" : has.includes("error") ? "no se pudo leer" : "no"}`,
    );
  }
  return 0;
}

export async function resume(p: SchedulableProviderId, d: CommandDeps): Promise<number> {
  const paths = schedulePaths(d.repoRoot, d.home);
  const state = readState(paths.state);
  if (providerState(state, p).paused === null) {
    d.out("No estaba pausado.");
    return 0;
  }
  writeState(paths.state, setPause(state, p, null));
  d.out(`${SCHEDULE_LABELS[p]} reanudado: la próxima corrida programada lo incluye.`);
  return 0;
}
