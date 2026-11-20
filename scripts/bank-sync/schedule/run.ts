// Wrapper de la corrida programada: un hijo `pnpm bank-sync` por proveedor, en secuencia.
import { rotateDiagnostics } from "../core/diagnostics.ts";
import { acquireLock, readLock, releaseLock } from "../core/lock.ts";
import type { BankSyncErrorCode } from "../core/errors.ts";
import { parseEventLine } from "../core/events.ts";
import type { RunSummary } from "../core/events.ts";
import { createSecretScrubber } from "../core/secrets.ts";
import { todayInTimeZone } from "../../../src/lib/periods.ts";
import { modeFor } from "./config.ts";
import type { ScheduleConfig } from "./config.ts";
import { CHILD_TIMEOUT_MS, schedulePaths, SYNC_ENTRY } from "./constants.ts";
import { readCredentials } from "./keychain.ts";
import { logFileName, openRunLog, rotateLogs } from "./logs.ts";
import type { Notification } from "./notify.ts";
import { decideOutcome, preflightNotification, waitingNotification } from "./outcome.ts";
import { providerState, readState, writeState } from "./state.ts";
import type { ScheduleState } from "./state.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { SpawnChild, SystemRunner } from "./system.ts";

export type ScheduledRunDeps = {
  repoRoot: string;
  home: string;
  config: ScheduleConfig;
  runner: SystemRunner;
  spawnChild: SpawnChild;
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

/** Argumentos del hijo `pnpm bank-sync <p>`; `--headful` solo si el banco está configurado con ventana. */
export function childArgs(config: ScheduleConfig, p: SchedulableProviderId): string[] {
  const args = [config.tsxCli, SYNC_ENTRY, p, "--email", config.email, "--commit", "--save-session", "--json-events"];
  if (modeFor(config, p) === "headful") args.push("--headful");
  return args;
}

const CREDENTIAL_ENV_RE = /^(BANCOCHILE|FALABELLA)_/;

export async function runScheduled(
  trigger: "scheduled" | "run-now",
  deps: ScheduledRunDeps,
): Promise<number> {
  const { config, repoRoot, runner, notify } = deps;
  const paths = schedulePaths(repoRoot, deps.home);
  const startedAt = deps.now();
  const today = todayInTimeZone("America/Santiago", startedAt);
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
  try {
    for (const p of config.providers) {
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
  return failed ? 1 : 0;
}
