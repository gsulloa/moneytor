// Wrapper de la corrida programada: un hijo `pnpm bank-sync` por proveedor, en secuencia.
import { mkdirSync } from "node:fs";
import { rotateDiagnostics } from "../core/diagnostics.ts";
import { acquireLock, readLock, releaseLock } from "../core/lock.ts";
import { EXIT_CODES } from "../core/errors.ts";
import type { BankSyncErrorCode } from "../core/errors.ts";
import { parseEventLine } from "../core/events.ts";
import type { RunSummary } from "../core/events.ts";
import { createSecretScrubber } from "../core/secrets.ts";
import { todayInTimeZone } from "../../../src/lib/periods.ts";
import { modeFor, onceDailyFor } from "./config.ts";
import type { ScheduleConfig } from "./config.ts";
import { chromiumFailedNotification, ensureChromium } from "./chromium.ts";
import type { ChromiumProbe } from "./chromium.ts";
import {
  CHILD_TIMEOUT_MS,
  CHROMIUM_INSTALL_TIMEOUT_MS,
  LAUNCH_CHROME_SCHEDULED,
  ONCE_DAILY_TIME_ZONE,
  playwrightCliPath,
  schedulePaths,
  SYNC_ENTRY,
} from "./constants.ts";
import { readCredentials } from "./keychain.ts";
import { logFileName, openRunLog, rotateLogs } from "./logs.ts";
import type { Notification } from "./notify.ts";
import { decideOutcome, preflightNotification, waitingNotification } from "./outcome.ts";
import { providerState, readState, writeState } from "./state.ts";
import type { ProviderState, ScheduleState } from "./state.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { SpawnChild, SystemRunner } from "./system.ts";

export type ScheduledRunDeps = {
  repoRoot: string;
  home: string;
  config: ScheduleConfig;
  runner: SystemRunner;
  spawnChild: SpawnChild;
  /** Chromium de Playwright en la ruta estable (#126). */
  chromium: ChromiumProbe;
  notify: (n: Notification) => Promise<void>;
  now: () => Date;
  pid: number;
  isAlive: (pid: number) => boolean;
  env: NodeJS.ProcessEnv;
  /** run-now: además imprime en la terminal */
  echo?: (line: string) => void;
  signal?: AbortSignal;
  randomToken: () => string;
  /** HH:MM:SS para el log (tests fijos) */
  clock?: () => string;
};

/**
 * Argumentos del hijo `pnpm bank-sync <p>`; `--headful` solo si el banco está configurado con ventana.
 * Los proveedores con --launch-chrome (Santander España y Wise) usan su propio Chrome con ventana: sin --save-session ni --headful.
 * Wise va siempre en modo navegador (nunca API).
 */
export function childArgs(config: ScheduleConfig, p: SchedulableProviderId): string[] {
  if (LAUNCH_CHROME_SCHEDULED.includes(p)) {
    const args = [config.tsxCli, SYNC_ENTRY, p, "--email", config.email, "--commit", "--json-events", "--launch-chrome"];
    if (p === "wise") args.push("--mode", "browser");
    return args;
  }
  const args = [config.tsxCli, SYNC_ENTRY, p, "--email", config.email, "--commit", "--save-session", "--json-events"];
  if (modeFor(config, p) === "headful") args.push("--headful");
  return args;
}

const CREDENTIAL_ENV_RE = /^(BANCOCHILE|FALABELLA|SANTANDER_ES|WISE)_/;

/** true si p es "una vez al día" y ya terminó ok hoy (America/Santiago). */
export function skipOnceDaily(
  config: Pick<ScheduleConfig, "onceDaily">,
  p: SchedulableProviderId,
  ps: Pick<ProviderState, "lastRun">,
  today: string, // YYYY-MM-DD en America/Santiago
): boolean {
  if (!onceDailyFor(config).includes(p)) return false;
  if (ps.lastRun?.code !== "ok") return false;
  const finished = new Date(ps.lastRun.finishedAt);
  if (Number.isNaN(finished.getTime())) return false;
  return todayInTimeZone(ONCE_DAILY_TIME_ZONE, finished) === today;
}

export async function runScheduled(
  trigger: "scheduled" | "run-now",
  deps: ScheduledRunDeps,
): Promise<number> {
  const { config, repoRoot, runner, notify } = deps;
  const paths = schedulePaths(repoRoot, deps.home);
  const startedAt = deps.now();
  const today = todayInTimeZone(ONCE_DAILY_TIME_ZONE, startedAt);
  rotateLogs(paths.logsDir, today, config.keepDays);
  const rotatedDiag = rotateDiagnostics(repoRoot, today, config.keepDays);

  const scrubber = createSecretScrubber();
  const log = openRunLog(paths.logsDir, today, (s) => scrubber.text(s), deps.clock);
  const say = (scope: string, text: string) => {
    log.line(scope, text);
    deps.echo?.(scrubber.text(`[${scope}] ${text}`));
  };

  say("agenda", `Inicio (${trigger}); proveedores: ${config.providers.join(", ")}`);
  if (rotatedDiag.deleted.length > 0) {
    say("agenda", `Diagnósticos de más de ${config.keepDays} días borrados: ${rotatedDiag.deleted.length}.`);
  }

  const token = deps.randomToken();
  const lock = acquireLock(
    paths.lock,
    { pid: deps.pid, token, owner: "scheduled", startedAt: startedAt.toISOString() },
    { isAlive: deps.isAlive, now: deps.now },
  );
  if (!lock.ok) {
    const holder = readLock(paths.lock);
    const who =
      holder !== null && holder !== "corrupt"
        ? `pid ${holder.pid}, ${holder.owner === "scheduled" ? "programada" : "manual"}`
        : `pid ${lock.holder.pid}`;
    say("agenda", `Omitida: hay otra corrida en curso (${who}).`);
    const s = readState(paths.state);
    writeState(paths.state, {
      ...s,
      lastRun: {
        startedAt: startedAt.toISOString(),
        finishedAt: deps.now().toISOString(),
        trigger,
        skipped: "locked",
      },
    });
    return 0;
  }

  let state: ScheduleState = readState(paths.state);
  let failed = false;
  let preflightFailed = false;
  try {
    const active = config.providers.filter((p) => !providerState(state, p).paused);
    if (active.length > 0) {
      const chromium = await ensureChromium({
        probe: deps.chromium,
        prepareDir: () => mkdirSync(deps.chromium.browsersPath, { recursive: true, mode: 0o700 }),
        install: async () => {
          const env: NodeJS.ProcessEnv = { ...deps.env, PLAYWRIGHT_BROWSERS_PATH: deps.chromium.browsersPath };
          for (const k of Object.keys(env)) if (CREDENTIAL_ENV_RE.test(k)) delete env[k];
          const r = await deps.spawnChild({
            command: config.nodePath,
            args: [playwrightCliPath(repoRoot), "install", "chromium"],
            cwd: repoRoot,
            env,
            timeoutMs: CHROMIUM_INSTALL_TIMEOUT_MS,
            signal: deps.signal,
            onStdoutLine: (l) => say("chromium", l),
            onStderrLine: (l) => say("chromium", l),
          });
          if (r.timedOut) return { ok: false, detail: "superó 5 min" };
          if (r.aborted) return { ok: false, detail: "interrumpida" };
          return r.exitCode === 0
            ? { ok: true }
            : { ok: false, detail: `código ${r.exitCode ?? "sin código"}` };
        },
        log: (t) => say("agenda", t),
      });
      if (chromium.status === "failed") {
        say("agenda", chromium.message);
        await notify(chromiumFailedNotification());
        const at = deps.now().toISOString();
        const providers = { ...state.providers };
        for (const p of active) {
          providers[p] = {
            ...providerState(state, p),
            lastRun: {
              at,
              finishedAt: at,
              trigger,
              exitCode: null,
              code: "config",
              summary: "Falta Chromium",
            },
          };
        }
        state = { ...state, providers };
        writeState(paths.state, state);
        preflightFailed = true;
      }
    }
    for (const p of preflightFailed ? [] : config.providers) {
      if (deps.signal?.aborted) break;
      const ps = providerState(state, p);
      const at = deps.now().toISOString();
      const record = (
        code: string,
        summary: string,
        exitCode: number | null,
        extra?: Partial<typeof ps>,
      ) => {
        state = {
          ...state,
          providers: {
            ...state.providers,
            [p]: {
              ...ps,
              ...extra,
              lastRun: { at, finishedAt: deps.now().toISOString(), trigger, exitCode, code, summary },
            },
          },
        };
        writeState(paths.state, state);
      };

      if (ps.paused) {
        say(
          p,
          `Pausado desde ${ps.paused.since} (${ps.paused.code}); se omite. Reanuda con pnpm bank-sync:schedule resume ${p}.`,
        );
        record("paused", "Pausado", null);
        continue;
      }

      if (skipOnceDaily(config, p, ps, today)) {
        say(p, "Ya terminó bien hoy; se omite (una vez al día).");
        continue; // sin record(): conservar el lastRun ok del día
      }

      const creds = await readCredentials(runner, p);
      if (!creds.ok) {
        const kind = creds.reason === "missing" ? "missing_credentials" : "keychain_error";
        say(p, kind === "missing_credentials" ? "Faltan credenciales en el Llavero." : "Llavero no disponible.");
        await notify(preflightNotification(p, kind));
        record(
          kind,
          kind === "missing_credentials" ? "Faltan credenciales" : "Llavero no disponible",
          null,
        );
        failed = true;
        continue;
      }
      scrubber.addSecret(...creds.secrets);

      const env: NodeJS.ProcessEnv = { ...deps.env };
      for (const k of Object.keys(env)) if (CREDENTIAL_ENV_RE.test(k)) delete env[k];
      Object.assign(env, creds.env, { BANK_SYNC_LOCK_TOKEN: token });

      let result: RunSummary | null = null;
      let errorCode: BankSyncErrorCode | "unexpected" | null = null;
      const pending: Promise<void>[] = [];
      const child = await deps.spawnChild({
        command: config.nodePath,
        args: childArgs(config, p),
        cwd: repoRoot,
        env,
        timeoutMs: CHILD_TIMEOUT_MS,
        signal: deps.signal,
        onStdoutLine: (l) => say(p, l),
        onStderrLine: (l) => {
          const ev = parseEventLine(l);
          if (!ev) return say(p, l);
          if (ev.type === "waiting_human") {
            say(p, `Esperando paso manual (${ev.kind}, hasta ${ev.timeoutSec} s)`);
            pending.push(notify(waitingNotification(p, ev.kind, ev.timeoutSec)));
          } else if (ev.type === "result") {
            result = ev.summary;
            say(p, "Resultado recibido");
          } else {
            errorCode = ev.code;
            say(p, `Error reportado: ${ev.code} (salida ${ev.exitCode})`);
          }
        },
      });
      await Promise.all(pending);

      const d = decideOutcome(
        {
          provider: p,
          exitCode: child.exitCode,
          timedOut: child.timedOut,
          aborted: child.aborted,
          result,
          errorCode,
        },
        ps.seenReviews,
        {
          now: deps.now(),
          logName: logFileName(today),
          prevSeenBalanceDiffs: ps.seenBalanceDiffs ?? [],
        },
      );
      for (const n of d.notifications) await notify(n);
      record(d.code, d.summary, child.exitCode, {
        paused: d.pause ?? ps.paused,
        seenReviews: d.seenReviews ?? ps.seenReviews,
        seenBalanceDiffs: d.seenBalanceDiffs ?? ps.seenBalanceDiffs ?? [],
      });
      say(p, `Fin: ${d.summary} (salida ${child.exitCode === null ? "sin código" : child.exitCode})`);
      if (!["ok", "paused", "interrupted"].includes(d.code)) failed = true;
    }
  } finally {
    state = {
      ...state,
      lastRun: {
        startedAt: startedAt.toISOString(),
        finishedAt: deps.now().toISOString(),
        trigger,
      },
    };
    writeState(paths.state, state);
    releaseLock(paths.lock, token);
    say("agenda", "Fin");
  }
  return preflightFailed ? EXIT_CODES.config : failed ? 1 : 0;
}
