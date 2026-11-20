import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bootoutCmd,
  bootstrapCmd,
  buildPlist,
  enableCmd,
  formatCmd,
  parseLaunchctlPrint,
  printCmd,
} from "./plist.ts";
import type { PlistInput } from "./plist.ts";

const base: PlistInput = {
  label: "cl.moneytor.bank-sync",
  nodePath: "/Users/u/.nvm/versions/node/v24.15.0/bin/node",
  tsxCli: "/Users/u/dev/moneytor/node_modules/tsx/dist/cli.mjs",
  repoRoot: "/Users/u/dev/moneytor",
  home: "/Users/u",
  times: [
    { hour: 9, minute: 30 },
    { hour: 21, minute: 0 },
  ],
  stdoutPath: "/Users/u/dev/moneytor/.bank-sync/logs/launchd.out.log",
  stderrPath: "/Users/u/dev/moneytor/.bank-sync/logs/launchd.err.log",
  browsersPath: "/Users/u/.bank-sync/ms-playwright",
};

test("buildPlist: incluye PLAYWRIGHT_BROWSERS_PATH fuera de Library/Caches", () => {
  const xml = buildPlist(base);
  assert.ok(
    xml.includes(
      "<key>PLAYWRIGHT_BROWSERS_PATH</key>\n    <string>/Users/u/.bank-sync/ms-playwright</string>",
    ),
  );
  assert.ok(!xml.includes("Library/Caches"));
});

test("buildPlist: con codexBin agrega MONEYTOR_CODEX_BIN", () => {
  const xml = buildPlist({ ...base, codexBin: "/opt/x/codex" });
  assert.ok(
    xml.includes("<key>MONEYTOR_CODEX_BIN</key>\n    <string>/opt/x/codex</string>"),
  );
  assert.ok(!buildPlist(base).includes("MONEYTOR_CODEX_BIN"));
});

const EXPECTED = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>cl.moneytor.bank-sync</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/u/.nvm/versions/node/v24.15.0/bin/node</string>
    <string>/Users/u/dev/moneytor/node_modules/tsx/dist/cli.mjs</string>
    <string>scripts/bank-sync/schedule/cli.ts</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key>
  <string>/Users/u/dev/moneytor</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>/Users/u</string>
    <key>PATH</key>
    <string>/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>PLAYWRIGHT_BROWSERS_PATH</key>
    <string>/Users/u/.bank-sync/ms-playwright</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict>
      <key>Hour</key>
      <integer>9</integer>
      <key>Minute</key>
      <integer>30</integer>
    </dict>
    <dict>
      <key>Hour</key>
      <integer>21</integer>
      <key>Minute</key>
      <integer>0</integer>
    </dict>
  </array>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>/Users/u/dev/moneytor/.bank-sync/logs/launchd.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/u/dev/moneytor/.bank-sync/logs/launchd.err.log</string>
</dict>
</plist>
`;

test("buildPlist: formato exacto", () => {
  assert.equal(buildPlist(base), EXPECTED);
});

test("buildPlist: escapa XML", () => {
  const out = buildPlist({ ...base, repoRoot: "/Users/u/a&b/<x>" });
  assert.ok(out.includes("<string>/Users/u/a&amp;b/&lt;x&gt;</string>"));
});

test("buildPlist: un horario es un array con un dict", () => {
  const out = buildPlist({ ...base, times: [{ hour: 7, minute: 5 }] });
  assert.equal(out.split("<key>Hour</key>").length - 1, 1);
  assert.ok(out.includes("<key>StartCalendarInterval</key>\n  <array>\n    <dict>"));
});

test("buildPlist: sin credenciales ni email", () => {
  const out = buildPlist(base);
  assert.ok(!/password/i.test(out));
  assert.ok(!/RUT/.test(out));
  assert.ok(!out.includes("@"));
});

test("comandos de launchctl", () => {
  assert.deepEqual(bootoutCmd(501), {
    cmd: "/bin/launchctl",
    args: ["bootout", "gui/501/cl.moneytor.bank-sync"],
  });
  assert.deepEqual(enableCmd(501).args, ["enable", "gui/501/cl.moneytor.bank-sync"]);
  assert.deepEqual(bootstrapCmd(501, "/p/x.plist"), {
    cmd: "/bin/launchctl",
    args: ["bootstrap", "gui/501", "/p/x.plist"],
  });
  assert.deepEqual(printCmd(501).args, ["print", "gui/501/cl.moneytor.bank-sync"]);
  assert.equal(
    formatCmd(bootstrapCmd(501, "/p/mi x.plist")),
    "/bin/launchctl bootstrap gui/501 '/p/mi x.plist'",
  );
});

test("parseLaunchctlPrint", () => {
  assert.deepEqual(
    parseLaunchctlPrint("\tstate = not running\n\truns = 3\n\tlast exit code = 0\n"),
    { state: "not running", lastExitCode: "0", runs: 3 },
  );
  assert.deepEqual(parseLaunchctlPrint(""), { state: null, lastExitCode: null, runs: null });
});
