import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BankSyncError } from "../core/errors.ts";
import { effectiveModes, modeFor, modeOverrides, onceDailyFor, readConfig, writeConfig } from "./config.ts";
import type { ScheduleConfig } from "./config.ts";
import { tmpDir } from "./test-helpers.ts";

const config: ScheduleConfig = {
  version: 1,
  email: "a@b.cl",
  providers: ["bancochile", "falabella"],
  times: ["09:30", "21:00"],
  keepDays: 14,
  nodePath: "/usr/local/bin/node",
  tsxCli: "/repo/node_modules/tsx/dist/cli.mjs",
  installedAt: "2026-11-10T12:00:00.000Z",
};

test("roundtrip con modo 0600", () => {
  const p = join(tmpDir(), ".bank-sync", "schedule.json");
  writeConfig(p, config);
  assert.deepEqual(readConfig(p), config);
  assert.equal(statSync(p).mode & 0o777, 0o600);
});

test("inexistente: null", () => {
  assert.equal(readConfig(join(tmpDir(), "no.json")), null);
});

test("inválido: lanza config", () => {
  const p = join(tmpDir(), "schedule.json");
  writeFileSync(p, JSON.stringify({ ...config, times: ["25:00"] }));
  assert.throws(() => readConfig(p), (e) => e instanceof BankSyncError && e.code === "config");
  writeFileSync(p, JSON.stringify({ ...config, providers: ["bancochile", "bancochile"] }));
  assert.throws(() => readConfig(p), BankSyncError);
  writeFileSync(p, "{");
  assert.throws(() => readConfig(p), BankSyncError);
  writeFileSync(p, JSON.stringify({ ...config, modesVersion: 3 }));
  assert.throws(() => readConfig(p), BankSyncError);
});

test("modeFor: defaults y overrides", () => {
  assert.equal(modeFor(config, "falabella"), "headful");
  assert.equal(modeFor(config, "bancochile"), "headful");
  const c = { ...config, modesVersion: 2, modes: { falabella: "headless", bancochile: "headless" } } as const;
  assert.equal(modeFor(c, "falabella"), "headless");
  assert.equal(modeFor(c, "bancochile"), "headless");
});

test("modeFor: migra schedule.json de #63", () => {
  const legacy = { ...config, modes: { bancochile: "headless", falabella: "headful", "santander-es": "headful", wise: "headful" } } as const;
  assert.equal(modeFor(legacy, "bancochile"), "headful");
  assert.equal(modeFor(legacy, "falabella"), "headful");
  const explicit = { ...config, modes: { bancochile: "headful", falabella: "headless" } } as const;
  assert.equal(modeFor(explicit, "bancochile"), "headful");
  assert.equal(modeFor(explicit, "falabella"), "headless");
});

test("effectiveModes y modeOverrides", () => {
  assert.deepEqual(effectiveModes(null), { bancochile: "headful", falabella: "headful", "santander-es": "headful", wise: "headful" });
  assert.deepEqual(modeOverrides({ bancochile: "headful", falabella: "headful", "santander-es": "headful", wise: "headful" }), {});
  assert.deepEqual(modeOverrides({ bancochile: "headless", falabella: "headful", "santander-es": "headful", wise: "headful" }), {
    bancochile: "headless",
  });
});

test("modes: roundtrip y valores inválidos", () => {
  const p = join(tmpDir(), "schedule.json");
  const c: ScheduleConfig = {
    ...config,
    modesVersion: 2,
    modes: { bancochile: "headless", falabella: "headful" },
  };
  writeConfig(p, c);
  assert.deepEqual(readConfig(p), c);
  writeFileSync(p, JSON.stringify({ ...config, modes: { falabella: "visible" } }));
  assert.throws(() => readConfig(p), BankSyncError);
});

test("onceDaily: roundtrip, inválidos y default", () => {
  const p = join(tmpDir(), "schedule.json");
  const c: ScheduleConfig = { ...config, onceDaily: ["wise"] };
  writeConfig(p, c);
  assert.deepEqual(readConfig(p), c);
  for (const bad of [["nope"], ["wise", "wise"]]) {
    writeFileSync(p, JSON.stringify({ ...config, onceDaily: bad }));
    assert.throws(() => readConfig(p), (e) => e instanceof BankSyncError && e.code === "config");
  }
  assert.deepEqual(onceDailyFor({}), ["wise"]);
  assert.deepEqual(onceDailyFor({ onceDaily: [] }), []);
});
