import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { logFileName, logsToDelete, openRunLog, rotateLogs } from "./logs.ts";
import { tmpDir } from "./test-helpers.ts";

test("logsToDelete", () => {
  assert.deepEqual(
    logsToDelete(
      ["2026-10-01.log", "2026-11-01.log", "2026-11-10.log", "notas.txt", "launchd.out.log"],
      "2026-11-10",
      14,
    ),
    ["2026-10-01.log"],
  );
  assert.equal(logFileName("2026-11-10"), "2026-11-10.log");
});

test("rotateLogs borra viejos y trunca los de launchd", () => {
  const dir = join(tmpDir(), "logs");
  rotateLogs(dir, "2026-11-10", 14);
  writeFileSync(join(dir, "2026-10-01.log"), "x");
  writeFileSync(join(dir, "2026-11-09.log"), "x");
  writeFileSync(join(dir, "launchd.err.log"), "x".repeat(20));
  const r = rotateLogs(dir, "2026-11-10", 14, 10);
  assert.deepEqual(r.deleted, ["2026-10-01.log"]);
  assert.deepEqual(r.truncated, ["launchd.err.log"]);
  assert.equal(existsSync(join(dir, "2026-11-09.log")), true);
  assert.equal(statSync(join(dir, "launchd.err.log")).size, 0);
});

test("openRunLog oculta secretos y usa modo 0600", () => {
  const dir = join(tmpDir(), "logs");
  const log = openRunLog(dir, "2026-11-10", (s) => s.replaceAll("s3cr3t", "****"), () => "10:00:00");
  log.line("bancochile", "clave s3cr3t");
  const content = readFileSync(log.path, "utf8");
  assert.equal(content, "10:00:00 [bancochile] clave ****\n");
  assert.ok(!content.includes("s3cr3t"));
  assert.equal(statSync(log.path).mode & 0o777, 0o600);
});
