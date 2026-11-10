import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError, EXIT_CODES } from "../../bank-sync/core/errors.ts";
import type { CommandResult } from "../../bank-sync/schedule/system.ts";
import type { Cmd } from "../../bank-sync/schedule/plist.ts";
import { addTokenScript, findTokenCmd, readRefreshToken, saveRefreshToken } from "./keychain.ts";
import type { ReceiptsRunner } from "./system.ts";

function fakeRunner(results: CommandResult[]) {
  const calls: { kind: "run" | "input"; cmd: Cmd; input?: string }[] = [];
  const next = () => results.shift() ?? { code: 0, stdout: "", stderr: "" };
  const runner: ReceiptsRunner = {
    async run(cmd) {
      calls.push({ kind: "run", cmd });
      return next();
    },
    async runWithInput(cmd, input) {
      calls.push({ kind: "input", cmd, input });
      return next();
    },
  };
  return { runner, calls };
}

test("findTokenCmd termina en -w solo con valor", () => {
  assert.equal(findTokenCmd(true).args.at(-1), "-w");
  assert.notEqual(findTokenCmd(false).args.at(-1), "-w");
});

test("addTokenScript", () => {
  const s = addTokenScript("1//0gAbc-_.");
  assert.ok(s.includes('-w "1//0gAbc-_."'));
  assert.ok(s.endsWith("\n"));
  for (const bad of ["a b", 'a"b', "a'b"]) {
    assert.throws(
      () => addTokenScript(bad),
      (e) => e instanceof BankSyncError && e.code === "auth" && !e.message.includes(bad),
    );
  }
});

test("readRefreshToken", async () => {
  await assert.rejects(
    readRefreshToken(fakeRunner([{ code: 44, stdout: "", stderr: "" }]).runner),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "auth" &&
      EXIT_CODES[e.code] === 10 &&
      e.message.includes("pnpm receipts-sync auth"),
  );
  assert.equal(
    await readRefreshToken(fakeRunner([{ code: 0, stdout: "1//tok\n", stderr: "" }]).runner),
    "1//tok",
  );
  await assert.rejects(
    readRefreshToken(fakeRunner([{ code: 1, stdout: "", stderr: "" }]).runner),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
});

test("saveRefreshToken manda el token solo por stdin", async () => {
  const { runner, calls } = fakeRunner([]);
  await saveRefreshToken(runner, "1//secretToken");
  assert.equal(calls[0].kind, "input");
  assert.deepEqual(calls[0].cmd.args, ["-i"]);
  assert.ok(calls[0].input?.includes("1//secretToken"));
  assert.equal(calls[1].kind, "run");
  assert.notEqual(calls[1].cmd.args.at(-1), "-w");
  for (const c of calls) assert.ok(!c.cmd.args.some((a) => a.includes("secretToken")));
});
