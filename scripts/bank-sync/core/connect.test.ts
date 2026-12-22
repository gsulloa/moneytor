import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError } from "./errors.ts";
import {
  chromeLaunchSpec,
  chromeManualCommand,
  classifyConnectError,
  connectConflict,
  extractConnectFlag,
  isLoopbackHost,
  notListeningMessage,
  parseChromeArgs,
  resolveConnectUrl,
} from "./connect.ts";
import { launchChromeOptions } from "./launch-chrome.ts";

const isUsage = (e: unknown) => e instanceof BankSyncError && e.code === "usage";

test("extractConnectFlag", () => {
  assert.deepEqual(extractConnectFlag(["--email", "a@b.cl"]), {
    rest: ["--email", "a@b.cl"],
    raw: undefined,
  });
  assert.equal(extractConnectFlag(["--connect", "--email", "a@b.cl"]).raw, null);
  assert.equal(extractConnectFlag(["--email", "a@b.cl", "--connect"]).raw, null);
  assert.deepEqual(extractConnectFlag(["--connect", "http://127.0.0.1:9333", "--commit"]), {
    rest: ["--commit"],
    raw: "http://127.0.0.1:9333",
  });
  assert.equal(extractConnectFlag(["--connect=9333"]).raw, "9333");
  assert.throws(() => extractConnectFlag(["--connect="]), isUsage);
  assert.throws(() => extractConnectFlag(["--connect", "--connect=9333"]), isUsage);
});

test("resolveConnectUrl", () => {
  assert.equal(resolveConnectUrl(null), "http://127.0.0.1:9222");
  assert.equal(resolveConnectUrl("9333"), "http://127.0.0.1:9333");
  assert.equal(resolveConnectUrl("http://localhost:9222/"), "http://localhost:9222");
  assert.equal(resolveConnectUrl("http://[::1]:9222"), "http://[::1]:9222");
  assert.equal(
    resolveConnectUrl("ws://127.0.0.1:9222/devtools/browser/abc"),
    "ws://127.0.0.1:9222/devtools/browser/abc",
  );
  for (const bad of [
    "0",
    "70000",
    "http://192.168.1.5:9222",
    "http://0.0.0.0:9222",
    "ftp://127.0.0.1:9222",
    "127.0.0.1:9222",
    "chrome",
  ]) {
    assert.throws(() => resolveConnectUrl(bad), isUsage, bad);
  }
  assert.throws(
    () => resolveConnectUrl("http://192.168.1.5:9222"),
    (e) => isUsage(e) && (e as Error).message.includes("direcciones locales"),
  );
});

test("isLoopbackHost", () => {
  for (const h of ["127.0.0.1", "127.1.2.3", "localhost", "[::1]"]) {
    assert.equal(isLoopbackHost(h), true, h);
  }
  for (const h of ["10.0.0.1", "example.com", "127.0.0.1.nip.io"]) {
    assert.equal(isLoopbackHost(h), false, h);
  }
});

test("connectConflict", () => {
  const base = { connect: "http://127.0.0.1:9222", headful: false, saveSession: false };
  assert.equal(connectConflict({ ...base, connect: null, headful: true }), null);
  assert.match(connectConflict({ ...base, headful: true }) ?? "", /--headful/);
  assert.match(connectConflict({ ...base, saveSession: true }) ?? "", /--save-session/);
  assert.match(connectConflict({ ...base, headful: true, saveSession: true }) ?? "", /--headful/);
  assert.equal(connectConflict(base), null);
});

test("chromeLaunchSpec", () => {
  const mac = chromeLaunchSpec({ platform: "darwin", home: "/Users/x", port: 9222 });
  assert.equal(mac.command, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.deepEqual(mac.args, [
    "--remote-debugging-port=9222",
    "--remote-debugging-address=127.0.0.1",
    "--user-data-dir=/Users/x/.bank-sync/chrome-profile",
  ]);
  for (const a of mac.args) {
    assert.ok(!a.includes("AutomationControlled"));
    assert.ok(!a.includes("disable-blink-features"));
  }
  assert.equal(
    chromeLaunchSpec({ platform: "linux", home: "/h", port: 9222 }).command,
    "google-chrome",
  );
  assert.throws(
    () => chromeLaunchSpec({ platform: "win32", home: "C:\\h", port: 9222 }),
    (e) => e instanceof BankSyncError && e.code === "config",
  );
});

test("chromeManualCommand y notListeningMessage", () => {
  assert.equal(
    chromeManualCommand("darwin", 9222),
    '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="$HOME/.bank-sync/chrome-profile"',
  );
  const a = notListeningMessage("http://127.0.0.1:9222", "darwin");
  assert.ok(a.includes("pnpm bank-sync chrome"));
  assert.ok(!a.includes("--port"));
  assert.ok(a.includes(chromeManualCommand("darwin", 9222)));
  const b = notListeningMessage("http://127.0.0.1:9333", "darwin");
  assert.ok(b.includes("--port 9333"));
  assert.ok(b.includes("--remote-debugging-port=9333"));
});

test("classifyConnectError", () => {
  assert.equal(
    classifyConnectError("browserType.connectOverCDP: connect ECONNREFUSED 127.0.0.1:9222"),
    "not_listening",
  );
  assert.equal(classifyConnectError("Timeout 10000ms exceeded"), "other");
});

test("parseChromeArgs", () => {
  assert.deepEqual(parseChromeArgs([]), { kind: "run", port: 9222 });
  assert.deepEqual(parseChromeArgs(["--port", "9333"]), { kind: "run", port: 9333 });
  assert.deepEqual(parseChromeArgs(["--help"]), { kind: "help" });
  assert.throws(() => parseChromeArgs(["--port", "80"]), isUsage);
  assert.throws(() => parseChromeArgs(["--nope"]), isUsage);
});

test("sin flags de evasión en ningún modo", () => {
  const opts = JSON.stringify(launchChromeOptions("/x"));
  for (const bad of [
    "AutomationControlled",
    "disable-blink-features",
    "ignoreDefaultArgs",
    "args",
    "userAgent",
    "viewport",
    "locale",
  ]) {
    assert.ok(!opts.includes(bad), bad);
  }
  for (const file of [
    "scripts/bank-sync/core/browser.ts",
    "scripts/bank-sync/core/launch-chrome.ts",
    "scripts/bank-sync/providers/santander-es/index.ts",
    "scripts/bank-sync/providers/santander-es/promo.ts",
    "scripts/bank-sync/providers/santander-es/session.ts",
    "scripts/bank-sync/providers/santander-es/ui.ts",
    "scripts/bank-sync/providers/santander-es/login.ts",
    "scripts/bank-sync/providers/santander-es/login-ui.ts",
    "scripts/bank-sync/providers/wise/index.ts",
    "scripts/bank-sync/providers/wise/web.ts",
    "scripts/bank-sync/providers/wise/web-parse.ts",
    "scripts/bank-sync/providers/wise/web-details.ts",
    "scripts/bank-sync/providers/wise/web-classify.ts",
    "scripts/bank-sync/providers/wise/connect.ts",
  ]) {
    const src = readFileSync(file, "utf8");
    for (const bad of [
      "AutomationControlled",
      "disable-blink-features",
      "ignoreDefaultArgs",
      "addInitScript",
      "userAgent",
    ]) {
      assert.ok(!src.includes(bad), `${file}: ${bad}`);
    }
  }
});
