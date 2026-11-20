import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBrowsersPath, resolveBrowsersPath, stableBrowsersPath } from "./browsers-path.ts";

test("stableBrowsersPath cuelga del HOME y no de Library/Caches", () => {
  assert.equal(stableBrowsersPath("/Users/u"), "/Users/u/.bank-sync/ms-playwright");
  assert.ok(!stableBrowsersPath("/Users/u").includes("Library/Caches"));
});

test("resolveBrowsersPath: vacío o ausente usa la ruta estable", () => {
  const stable = "/Users/u/.bank-sync/ms-playwright";
  assert.equal(resolveBrowsersPath({}, "/Users/u"), stable);
  assert.equal(resolveBrowsersPath({ PLAYWRIGHT_BROWSERS_PATH: "" }, "/Users/u"), stable);
  assert.equal(resolveBrowsersPath({ PLAYWRIGHT_BROWSERS_PATH: "  " }, "/Users/u"), stable);
});

test("resolveBrowsersPath respeta un valor definido", () => {
  assert.equal(resolveBrowsersPath({ PLAYWRIGHT_BROWSERS_PATH: "/opt/pw" }, "/Users/u"), "/opt/pw");
});

test("applyBrowsersPath modifica el env recibido y devuelve el valor", () => {
  const env: Record<string, string | undefined> = {};
  const r = applyBrowsersPath(env, "/Users/u");
  assert.equal(r, "/Users/u/.bank-sync/ms-playwright");
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, r);
  const env2: Record<string, string | undefined> = { PLAYWRIGHT_BROWSERS_PATH: "/opt/pw" };
  assert.equal(applyBrowsersPath(env2, "/Users/u"), "/opt/pw");
  assert.equal(env2.PLAYWRIGHT_BROWSERS_PATH, "/opt/pw");
});
