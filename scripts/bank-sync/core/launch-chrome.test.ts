import assert from "node:assert/strict";
import { test } from "node:test";
import { chromeProfileDir } from "./connect.ts";
import { BankSyncError } from "./errors.ts";
import {
  isProfileInUseError,
  launchChromeConflict,
  launchChromeExecutable,
  launchChromeOptions,
  launchChromeProfileDir,
  resolveBrowserMode,
} from "./launch-chrome.ts";

const code = (c: string) => (e: unknown) => e instanceof BankSyncError && e.code === c;

test("launchChromeProfileDir: por proveedor y distinto del perfil CDP", () => {
  assert.equal(
    launchChromeProfileDir("/Users/x", "santander-es"),
    "/Users/x/.bank-sync/chrome-launch/santander-es",
  );
  assert.equal(launchChromeProfileDir("/Users/x", "wise"), "/Users/x/.bank-sync/chrome-launch/wise");
  assert.notEqual(launchChromeProfileDir("/Users/x", "santander-es"), chromeProfileDir("/Users/x"));
});

test("launchChromeExecutable: solo macOS", () => {
  assert.equal(
    launchChromeExecutable("darwin"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
  assert.throws(() => launchChromeExecutable("linux"), code("config"));
  assert.throws(() => launchChromeExecutable("win32"), code("config"));
});

test("launchChromeOptions: exactamente headless y executablePath", () => {
  const o = launchChromeOptions("/x/Chrome");
  assert.deepEqual(o, { headless: false, executablePath: "/x/Chrome" });
  assert.deepEqual(Object.keys(o).sort(), ["executablePath", "headless"]);
});

test("resolveBrowserMode", () => {
  assert.equal(resolveBrowserMode({ connect: "http://127.0.0.1:9222", launchChrome: false }), "connect");
  assert.equal(resolveBrowserMode({ connect: null, launchChrome: true }), "launch-chrome");
  assert.equal(resolveBrowserMode({ connect: null, launchChrome: false }), "playwright");
  assert.throws(
    () => resolveBrowserMode({ connect: "http://127.0.0.1:9222", launchChrome: true }),
    code("usage"),
  );
});

test("launchChromeConflict", () => {
  const base = {
    providerId: "santander-es" as const,
    launchChrome: true,
    connect: null,
    headful: false,
    saveSession: false,
  };
  assert.equal(launchChromeConflict({ ...base, launchChrome: false, headful: true }), null);
  assert.equal(launchChromeConflict(base), null);
  assert.equal(launchChromeConflict({ ...base, providerId: "wise" }), null);
  for (const providerId of ["fake", "falabella"] as const) {
    assert.match(
      launchChromeConflict({ ...base, providerId }) ?? "",
      /solo está disponible para santander-es/,
    );
  }
  assert.match(launchChromeConflict({ ...base, connect: "http://127.0.0.1:9222" }) ?? "", /--connect/);
  assert.match(launchChromeConflict({ ...base, headful: true }) ?? "", /--headful/);
  assert.match(launchChromeConflict({ ...base, saveSession: true }) ?? "", /--save-session/);
});

test("isProfileInUseError", () => {
  assert.equal(
    isProfileInUseError("Failed to create a ProcessSingleton for your profile directory"),
    true,
  );
  assert.equal(isProfileInUseError("Timeout 30000ms exceeded"), false);
});
