// Entrada: pnpm bank-sync:schedule <install|uninstall|status|run-now|resume>  (ver docs/bank-sync.md)
import "../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { todayInTimeZone } from "../../../src/lib/periods.ts";
import { createInterface } from "node:readline/promises";
import { findOnPath } from "../../categorize-suggest/core/codex.ts";
import { BankSyncError, exitCodeFor } from "../core/errors.ts";
import { resolveBrowsersPath } from "../core/browsers-path.ts";
import { isPidAlive } from "../core/lock.ts";
import { buildScheduleHelp, parseScheduleArgs } from "./args.ts";
import { install, resume, status, uninstall } from "./commands.ts";
import type { CommandDeps } from "./commands.ts";
import { readConfig } from "./config.ts";
import { ONCE_DAILY_TIME_ZONE, schedulePaths, SYNC_ENTRY } from "./constants.ts";
import { CREDENTIAL_FIELDS } from "./keychain.ts";
import { createNotifier, createPrintingNotifier } from "./notify.ts";
import { formatCmd } from "./plist.ts";
import { childArgs, runScheduled, skipOnceDaily } from "./run.ts";
import { providerState, readState } from "./state.ts";
import {
  createChildSpawner,
  createChromiumProbe,
  createPrintingRunner,
  createSystemRunner,
} from "./system.ts";

const out = (line: string) => {
  process.stdout.write(`${line}\n`);
};

async function ask(q: string): Promise<string> {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(q);
  } finally {
    rl.close(); // se cierra antes de que security pida la clave
  }
}

async function main(argv: string[]): Promise<number> {
  const cwd = process.cwd();
  if (!existsSync(join(cwd, SYNC_ENTRY))) {
    process.stderr.write("Error: ejecuta `pnpm bank-sync:schedule` desde la raíz del repo.\n");
    return 2;
  }
  const cmd = parseScheduleArgs(argv);
  if (cmd.kind === "help") {
    out(buildScheduleHelp());
    return 0;
  }

  const home = homedir();
  const browsersPath = resolveBrowsersPath(process.env, home);
  const dryRun = "dryRun" in cmd ? cmd.dryRun : cmd.kind === "install" ? cmd.options.dryRun : false;
  const deps: CommandDeps = {
    repoRoot: cwd,
    home,
    uid: process.getuid?.() ?? 0,
    nodePath: process.execPath,
    platform: process.platform,
    runner: dryRun ? createPrintingRunner(out) : createSystemRunner(),
    ask,
    isTty: Boolean(process.stdin.isTTY),
    out,
    now: () => new Date(),
    codexBin: process.env.MONEYTOR_CODEX_BIN || findOnPath("codex", process.env.PATH ?? ""),
    chromium: createChromiumProbe(browsersPath),
  };

  switch (cmd.kind) {
    case "install":
      return install(cmd.options, deps);
    case "uninstall":
      return uninstall({ forgetCredentials: cmd.forgetCredentials, dryRun: cmd.dryRun }, deps);
    case "status":
      return status(deps);
    case "resume":
      return resume(cmd.provider, deps);
    case "run":
    case "run-now": {
      const paths = schedulePaths(cwd, home);
      const interactive = cmd.kind === "run-now";
      const config = readConfig(paths.config);
      if (!config) {
        process.stderr.write("Agenda sin configurar: corre pnpm bank-sync:schedule install.\n");
        if (!interactive) {
          await createNotifier(createSystemRunner(), () => undefined)({
            title: "moneytor · bank-sync",
            message: "Agenda sin configurar. Corre pnpm bank-sync:schedule install.",
            sound: false,
          });
        }
        return 3;
      }
      if (cmd.kind === "run-now" && cmd.dryRun) {
        const state = readState(paths.state);
        const today = todayInTimeZone(ONCE_DAILY_TIME_ZONE, new Date());
        for (const p of config.providers) {
          const ps = providerState(state, p);
          out(
            `${p}: ${
              ps.paused
                ? `pausado desde ${ps.paused.since} (${ps.paused.code}); se omitiría`
                : skipOnceDaily(config, p, ps, today)
                  ? "ya terminó bien hoy; se omitiría (una vez al día)"
                  : "se correría"
            }`,
          );
          const env = CREDENTIAL_FIELDS[p].map((f) => `${f.env}=***`).join(" ");
          out(
            `  ${[env, formatCmd({ cmd: config.nodePath, args: childArgs(config, p) })].filter(Boolean).join(" ")}`,
          );
        }
        out(`Chromium: se verificaría en ${browsersPath} y, si falta, se instalaría una vez.`);
        out("(dry-run) no se lanzó ningún proceso.");
        return 0;
      }
      const ac = new AbortController();
      process.once("SIGTERM", () => ac.abort());
      process.once("SIGINT", () => ac.abort());
      const printOnly = cmd.kind === "run-now" && (cmd.noNotify || cmd.dryRun);
      return runScheduled(interactive ? "run-now" : "scheduled", {
        repoRoot: cwd,
        home,
        config,
        runner: deps.runner,
        spawnChild: createChildSpawner(),
        chromium: deps.chromium,
        notify: printOnly
          ? createPrintingNotifier(out)
          : createNotifier(createSystemRunner(), (m) => process.stderr.write(`${m}\n`)),
        now: () => new Date(),
        pid: process.pid,
        isAlive: isPidAlive,
        env: process.env,
        echo: interactive ? out : undefined,
        signal: ac.signal,
        randomToken: randomUUID,
      });
    }
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    if (e instanceof BankSyncError) {
      process.stderr.write(`Error: ${e.message}\n`);
    } else {
      process.stderr.write(`Error inesperado: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    process.exitCode = exitCodeFor(e);
  });
