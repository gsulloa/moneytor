// Lock de corridas: evita que se solapen corridas programadas y manuales. Fs real, deps inyectables.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

export type LockOwner = "scheduled" | "manual";
export type LockInfo = { pid: number; token: string; owner: LockOwner; startedAt: string /* ISO */ };
export const LOCK_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export type LockDeps = { isAlive?: (pid: number) => boolean; now?: () => Date; maxAgeMs?: number };

export function lockPath(repoRoot: string): string {
  return join(repoRoot, ".bank-sync", "run.lock");
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readLock(path: string): LockInfo | "corrupt" | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return "corrupt";
  }
  try {
    const v = JSON.parse(raw) as Partial<LockInfo> | null;
    if (
      v !== null &&
      typeof v === "object" &&
      typeof v.pid === "number" &&
      typeof v.token === "string" &&
      (v.owner === "scheduled" || v.owner === "manual") &&
      typeof v.startedAt === "string"
    ) {
      return { pid: v.pid, token: v.token, owner: v.owner, startedAt: v.startedAt };
    }
  } catch {
    // contenido corrupto
  }
  return "corrupt";
}

export function isLockStale(info: LockInfo | "corrupt", deps: LockDeps = {}): boolean {
  if (info === "corrupt") return true;
  const isAlive = deps.isAlive ?? isPidAlive;
  if (!isAlive(info.pid)) return true;
  const started = Date.parse(info.startedAt);
  if (Number.isNaN(started)) return true;
  const now = (deps.now ?? (() => new Date()))().getTime();
  return now - started > (deps.maxAgeMs ?? LOCK_MAX_AGE_MS);
}

function tryCreate(path: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  try {
    writeSync(fd, JSON.stringify(info));
  } finally {
    closeSync(fd);
  }
  return true;
}

export function acquireLock(
  path: string,
  info: LockInfo,
  deps: LockDeps = {},
): { ok: true; stolenFrom: LockInfo | "corrupt" | null } | { ok: false; holder: LockInfo } {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (tryCreate(path, info)) return { ok: true, stolenFrom: null };
  const current = readLock(path);
  if (current !== null && isLockStale(current, deps)) {
    try {
      unlinkSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (tryCreate(path, info)) return { ok: true, stolenFrom: current };
  } else if (current === null && tryCreate(path, info)) {
    // El lock se liberó entre el intento y la lectura.
    return { ok: true, stolenFrom: null };
  }
  const holder = readLock(path);
  return {
    ok: false,
    holder: holder !== null && holder !== "corrupt" ? holder : { ...info, pid: 0, token: "" },
  };
}

export function releaseLock(path: string, token: string): void {
  const current = readLock(path);
  if (current === null || current === "corrupt" || current.token !== token) return;
  try {
    unlinkSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
