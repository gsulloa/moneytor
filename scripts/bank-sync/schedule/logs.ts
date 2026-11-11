// Logs de las corridas programadas: un archivo por día, sin secretos y con rotación.
import { appendFileSync, mkdirSync, readdirSync, statSync, truncateSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../../../src/lib/periods.ts";
import { LAUNCHD_LOG_MAX_BYTES } from "./constants.ts";

export const LOG_NAME_RE = /^(\d{4}-\d{2}-\d{2})\.log$/;

export function logFileName(today: string): string {
  return `${today}.log`;
}

/** Logs con fecha anterior a (today - (keepDays - 1)). */
export function logsToDelete(names: string[], today: string, keepDays: number): string[] {
  const cutoff = addDays(today, -(keepDays - 1));
  return names.filter((n) => {
    const m = LOG_NAME_RE.exec(n);
    return m !== null && m[1] < cutoff;
  });
}

export function rotateLogs(
  dir: string,
  today: string,
  keepDays: number,
  maxLaunchdBytes: number = LAUNCHD_LOG_MAX_BYTES,
): { deleted: string[]; truncated: string[] } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const deleted: string[] = [];
  const truncated: string[] = [];
  for (const n of logsToDelete(readdirSync(dir), today, keepDays)) {
    try {
      unlinkSync(join(dir, n));
      deleted.push(n);
    } catch {
      // se reintenta en la próxima corrida
    }
  }
  for (const n of ["launchd.out.log", "launchd.err.log"]) {
    try {
      if (statSync(join(dir, n)).size > maxLaunchdBytes) {
        truncateSync(join(dir, n), 0);
        truncated.push(n);
      }
    } catch {
      // no existe
    }
  }
  return { deleted, truncated };
}

export type RunLog = { line(scope: string, text: string): void; path: string };

function localClock(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function openRunLog(
  dir: string,
  today: string,
  scrub: (s: string) => string,
  clock: () => string = localClock,
): RunLog {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, logFileName(today));
  return {
    path,
    line(scope, text) {
      appendFileSync(path, `${clock()} [${scope}] ${scrub(text)}\n`, { mode: 0o600 });
    },
  };
}
