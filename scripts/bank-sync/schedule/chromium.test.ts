import assert from "node:assert/strict";
import { test } from "node:test";
import { chromiumRevision, ensureChromium, playwrightInstallCmd } from "./chromium.ts";
import type { InstallAttempt } from "./chromium.ts";
import { createFakeChromium } from "./test-helpers.ts";
import type { FakeChromium } from "./test-helpers.ts";

function run(opts: {
  present: boolean;
  install?: (fake: FakeChromium) => Promise<InstallAttempt>;
  prepareThrows?: boolean;
  pathThrows?: boolean;
}) {
  const probe = createFakeChromium("/h/.bank-sync/ms-playwright", opts.present);
  if (opts.pathThrows) {
    probe.executablePath = async () => {
      throw new Error("Cannot find module 'playwright'\nstack");
    };
  }
  const counts = { install: 0, prepare: 0 };
  const logs: string[] = [];
  const result = ensureChromium({
    probe,
    prepareDir: () => {
      counts.prepare++;
      if (opts.prepareThrows) throw new Error("EACCES");
    },
    install: async () => {
      counts.install++;
      return opts.install ? opts.install(probe) : { ok: true };
    },
    log: (t) => logs.push(t),
  });
  return { result, counts, logs };
}

test("presente: no instala ni loguea", async () => {
  const { result, counts, logs } = run({ present: true });
  assert.equal((await result).status, "present");
  assert.deepEqual(counts, { install: 0, prepare: 0 });
  assert.equal(logs.length, 0);
});

test("falta e install ok: un intento y versión", async () => {
  const { result, counts, logs } = run({
    present: false,
    install: async (f) => {
      f.present = true;
      return { ok: true };
    },
  });
  const r = await result;
  assert.equal(r.status, "installed");
  assert.equal(r.status === "installed" && r.version, "1254");
  assert.equal(counts.install, 1);
  assert.ok(logs.some((l) => l.includes("Chromium reinstalado (v1254)")));
});

test("install devuelve error: failed con detalle", async () => {
  const { result, counts } = run({ present: false, install: async () => ({ ok: false, detail: "código 1" }) });
  const r = await result;
  assert.equal(r.status, "failed");
  assert.ok(r.status === "failed" && r.message.includes("código 1"));
  assert.equal(counts.install, 1);
});

test("install ok pero sigue faltando: no reintenta", async () => {
  const { result, counts } = run({ present: false });
  const r = await result;
  assert.ok(r.status === "failed" && r.message.includes("sigue faltando"));
  assert.equal(counts.install, 1);
});

test("install lanza: failed, un intento", async () => {
  const { result, counts } = run({
    present: false,
    install: async () => {
      throw new Error("boom");
    },
  });
  assert.equal((await result).status, "failed");
  assert.equal(counts.install, 1);
});

test("executablePath lanza: failed sin instalar", async () => {
  const { result, counts } = run({ present: false, pathThrows: true });
  const r = await result;
  assert.ok(r.status === "failed" && r.message.includes("pnpm install"));
  assert.equal(counts.install, 0);
});

test("prepareDir lanza: failed sin instalar", async () => {
  const { result, counts } = run({ present: false, prepareThrows: true });
  assert.equal((await result).status, "failed");
  assert.equal(counts.install, 0);
});

test("chromiumRevision", () => {
  assert.equal(chromiumRevision("/x/ms-playwright/chromium-1254/chrome-mac-arm64/Chromium.app"), "1254");
  assert.equal(chromiumRevision("/x/chromium_headless_shell-1254/a"), null);
  assert.equal(chromiumRevision("/x"), null);
});

test("playwrightInstallCmd", () => {
  assert.deepEqual(playwrightInstallCmd("/n/node", "/r", "/h/.bank-sync/ms-playwright"), {
    cmd: "/usr/bin/env",
    args: [
      "PLAYWRIGHT_BROWSERS_PATH=/h/.bank-sync/ms-playwright",
      "/n/node",
      "/r/node_modules/playwright/cli.js",
      "install",
      "chromium",
    ],
  });
});
