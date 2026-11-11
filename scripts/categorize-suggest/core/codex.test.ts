import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCodexArgs, codexEnv, findOnPath } from "./codex.ts";

const base = { workDir: "/w", schemaPath: "/s.json", outPath: "/o.json", model: null, ignoreUserConfig: true };

test("buildCodexArgs: formato exacto, termina en stdin", () => {
  assert.deepEqual(buildCodexArgs(base), [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--cd",
    "/w",
    "--color",
    "never",
    "--output-schema",
    "/s.json",
    "--output-last-message",
    "/o.json",
    "--ignore-user-config",
    "--ignore-rules",
    "-",
  ]);
});

test("buildCodexArgs: sin ignoreUserConfig y con modelo", () => {
  const args = buildCodexArgs({ ...base, ignoreUserConfig: false, model: "m-x" });
  assert.ok(!args.includes("--ignore-user-config"));
  assert.equal(args[args.indexOf("-m") + 1], "m-x");
  assert.equal(args.at(-1), "-");
});

test("codexEnv: solo lista blanca", () => {
  assert.deepEqual(
    codexEnv({
      DATABASE_URL: "x",
      DATABASE_URL_UNPOOLED: "y",
      BANCOCHILE_PASSWORD: "z",
      HOME: "/h",
      PATH: "/p",
    }),
    { HOME: "/h", PATH: "/p" },
  );
});

test("findOnPath", () => {
  const dir = mkdtempSync(join(tmpdir(), "moneytor-test-"));
  const file = join(dir, "codex");
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  assert.equal(findOnPath("codex", `/no/existe:${dir}`), file);
  assert.equal(findOnPath("codex", "/no/existe"), null);
});
