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
import { SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { ProviderState, ScheduleState } from "./state.ts";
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

test("roundtrip de santander-es conserva pausa, lastRun y huellas", () => {
  const p = join(tmpDir(), ".bank-sync", "state.json");
  const state: ScheduleState = {
    version: 1,
    providers: {
      "santander-es": {
        paused: { since: "2026-11-10T12:30:05.000Z", code: "auth" },
        lastRun: {
          at: "2026-11-10T12:30:00.000Z",
          finishedAt: "2026-11-10T12:30:05.000Z",
          trigger: "scheduled",
          exitCode: 1,
          code: "auth",
          summary: "Credenciales rechazadas",
        },
        seenReviews: ["r1", "r2"],
        seenBalanceDiffs: ["d1"],
      },
    },
    lastRun: null,
  };
  writeState(p, state);
  const read = readState(p);
  assert.deepEqual(read, state);
  assert.equal(providerState(read, "santander-es").paused?.code, "auth");
});

test("cubre todos los proveedores programables", () => {
  const p = join(tmpDir(), ".bank-sync", "state.json");
  const providers: Record<string, ProviderState> = {};
  for (const id of SCHEDULABLE_PROVIDERS) {
    providers[id] = {
      paused: { since: `s-${id}`, code: "blocked" },
      lastRun: null,
      seenReviews: [`rev-${id}`],
      seenBalanceDiffs: [`diff-${id}`],
    };
  }
  const state: ScheduleState = { version: 1, providers, lastRun: null };
  writeState(p, state);
  const read = readState(p);
  assert.deepEqual(read, state);
  assert.deepEqual(Object.keys(read.providers).sort(), [...SCHEDULABLE_PROVIDERS].sort());
});

test("state.json heredado con solo bancos chilenos se lee sin pérdidas", () => {
  const p = join(tmpDir(), "legacy.json");
  const lastRun = {
    at: "2026-11-09T09:30:00.000Z",
    finishedAt: "2026-11-09T09:30:10.000Z",
    trigger: "scheduled",
    exitCode: 0,
    code: "ok",
    summary: "ok",
  };
  const global = {
    startedAt: "2026-11-09T09:30:00.000Z",
    finishedAt: "2026-11-09T09:30:10.000Z",
    trigger: "scheduled",
  };
  writeFileSync(
    p,
    JSON.stringify({
      version: 1,
      providers: {
        bancochile: {
          paused: { since: "2026-11-08T09:30:00.000Z", code: "auth" },
          lastRun: null,
          seenReviews: ["a"],
        },
        falabella: { paused: null, lastRun, seenReviews: [], seenBalanceDiffs: ["b"] },
      },
      lastRun: global,
    }),
  );
  assert.deepEqual(readState(p), {
    version: 1,
    providers: {
      bancochile: {
        paused: { since: "2026-11-08T09:30:00.000Z", code: "auth" },
        lastRun: null,
        seenReviews: ["a"],
        seenBalanceDiffs: [],
      },
      falabella: { paused: null, lastRun, seenReviews: [], seenBalanceDiffs: ["b"] },
    },
    lastRun: global,
  });
});

test("clave de proveedor desconocida no invalida el estado", () => {
  const p = join(tmpDir(), "extra.json");
  const valid = { paused: null, lastRun: null, seenReviews: [], seenBalanceDiffs: [] };
  writeFileSync(
    p,
    JSON.stringify({
      version: 1,
      providers: {
        bancochile: { ...valid, paused: { since: "2026-11-08T09:30:00.000Z", code: "auth" } },
        "otro-banco": valid,
      },
      lastRun: null,
    }),
  );
  const read = readState(p);
  assert.equal(providerState(read, "bancochile").paused?.code, "auth");
  assert.equal("otro-banco" in read.providers, false);
});
