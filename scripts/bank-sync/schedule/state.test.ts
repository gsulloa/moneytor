import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  clearPauseAfterManualSuccess,
  emptyState,
  providerState,
  readState,
  setPause,
  writeState,
} from "./state.ts";
import { tmpDir } from "./test-helpers.ts";

const paused = () =>
  setPause(emptyState(), "bancochile", { since: "2026-11-10T12:30:05.000Z", code: "auth" });

test("readState: inexistente o corrupto da vacío", () => {
  const d = tmpDir();
  assert.deepEqual(readState(join(d, "nada.json")), emptyState());
  writeFileSync(join(d, "x.json"), "{no json");
  assert.deepEqual(readState(join(d, "x.json")), emptyState());
  writeFileSync(join(d, "y.json"), JSON.stringify({ version: 2 }));
  assert.deepEqual(readState(join(d, "y.json")), emptyState());
});

test("roundtrip con modo 0600", () => {
  const d = tmpDir();
  const p = join(d, ".bank-sync", "state.json");
  writeState(p, paused());
  assert.deepEqual(readState(p), paused());
  assert.equal(statSync(p).mode & 0o777, 0o600);
});

test("setPause no muta la entrada", () => {
  const s = emptyState();
  const t = setPause(s, "falabella", { since: "x", code: "blocked" });
  assert.deepEqual(s, emptyState());
  assert.equal(providerState(t, "falabella").paused?.code, "blocked");
  assert.equal(providerState(t, "bancochile").paused, null);
});

test("clearPauseAfterManualSuccess", () => {
  const d = tmpDir();
  const path = join(d, ".bank-sync", "state.json");
  const now = new Date();
  assert.equal(clearPauseAfterManualSuccess(d, "bancochile", now), false); // no existe
  writeState(path, emptyState());
  assert.equal(clearPauseAfterManualSuccess(d, "bancochile", now), false); // no pausado
  writeState(path, paused());
  assert.equal(clearPauseAfterManualSuccess(d, "wise", now), false);
  assert.equal(clearPauseAfterManualSuccess(d, "bancochile", now), true);
  assert.equal(providerState(readState(path), "bancochile").paused, null);
});
