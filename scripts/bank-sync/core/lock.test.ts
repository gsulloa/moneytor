import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { acquireLock, readLock, releaseLock } from "./lock.ts";
import type { LockInfo } from "./lock.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function lockFile(): string {
  const d = mkdtempSync(join(tmpdir(), "bs-lock-"));
  dirs.push(d);
  return join(d, ".bank-sync", "run.lock");
}
const info = (over: Partial<LockInfo> = {}): LockInfo => ({
  pid: 111,
  token: "t1",
  owner: "manual",
  startedAt: new Date().toISOString(),
  ...over,
});

test("lock libre: se toma", () => {
  const p = lockFile();
  const r = acquireLock(p, info(), { isAlive: () => true });
  assert.deepEqual(r, { ok: true, stolenFrom: null });
  assert.equal((readLock(p) as LockInfo).token, "t1");
});

test("lock tomado con PID vivo: no se toma", () => {
  const p = lockFile();
  acquireLock(p, info({ token: "a", pid: 5 }), { isAlive: () => true });
  const r = acquireLock(p, info({ token: "b" }), { isAlive: () => true });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.holder.pid, 5);
});

test("PID muerto: se roba", () => {
  const p = lockFile();
  acquireLock(p, info({ token: "a", pid: 5 }), { isAlive: () => true });
  const r = acquireLock(p, info({ token: "b" }), { isAlive: () => false });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal((r.stolenFrom as LockInfo).pid, 5);
  assert.equal((readLock(p) as LockInfo).token, "b");
});

test("contenido corrupto: se roba", () => {
  const p = lockFile();
  acquireLock(p, info(), { isAlive: () => true });
  writeFileSync(p, "xx");
  const r = acquireLock(p, info({ token: "b" }), { isAlive: () => true });
  assert.deepEqual(r, { ok: true, stolenFrom: "corrupt" });
});

test("más de 2 h con PID vivo: se roba", () => {
  const p = lockFile();
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  acquireLock(p, info({ startedAt: old }), { isAlive: () => true });
  const r = acquireLock(p, info({ token: "b" }), { isAlive: () => true });
  assert.equal(r.ok, true);
});

test("releaseLock solo borra con el token correcto", () => {
  const p = lockFile();
  acquireLock(p, info({ token: "a" }), { isAlive: () => true });
  releaseLock(p, "otro");
  assert.equal(existsSync(p), true);
  releaseLock(p, "a");
  assert.equal(existsSync(p), false);
  assert.doesNotThrow(() => releaseLock(p, "a"));
});
