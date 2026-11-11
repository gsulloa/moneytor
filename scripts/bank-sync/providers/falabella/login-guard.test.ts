import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { FALABELLA } from "./selectors.ts";
import { guardPreSubmit, homeErrorFor, visibleWithin } from "./site.ts";

function timeout(): Error {
  const e = new Error("locator.click: Timeout 20000ms exceeded");
  e.name = "TimeoutError";
  return e;
}

const empty = () => Promise.resolve("");

test("pre-submit TimeoutError on the password field is classified as antibot", async () => {
  await assert.rejects(
    guardPreSubmit(() => Promise.reject(timeout()), empty),
    (e: unknown) =>
      e instanceof BankSyncError &&
      e.code === "antibot" &&
      e.message.includes("sin el formulario de login") &&
      e.message.includes("No se envió tu clave"),
  );
});

test("mentions the site's error text when present", async () => {
  await assert.rejects(
    guardPreSubmit(
      () => Promise.reject(timeout()),
      () => Promise.resolve("¡Oops, tuvimos un problema"),
    ),
    (e: unknown) => e instanceof BankSyncError && e.message.includes("mensaje de error del sitio"),
  );
});

test("non-timeout errors pass through and success returns the value", async () => {
  const boom = new Error("boom");
  await assert.rejects(guardPreSubmit(() => Promise.reject(boom), empty), boom);
  assert.equal(await guardPreSubmit(() => Promise.resolve(7), empty), 7);
});

test("a timeout outside the guard (post-submit) keeps its original classification", async () => {
  await assert.rejects(Promise.reject(timeout()), (e: unknown) => !(e instanceof BankSyncError));
});

const noDiag = { status: 200, headful: true, diagnosticPath: null };

test("homeErrorFor: degraded es antibot y no dice mantención", () => {
  const e = homeErrorFor("degraded", noDiag);
  assert.equal(e.code, "antibot");
  assert.ok(e.message.includes("No se envió tu clave"));
  assert.ok(e.message.includes("Mi Cuenta"));
  assert.ok(!e.message.includes("está en mantención"));
});

test("homeErrorFor: maintenance", () => {
  const a = homeErrorFor("maintenance", { ...noDiag, status: null });
  assert.equal(a.code, "maintenance");
  assert.ok(a.message.includes("No se envió tu clave"));
  const b = homeErrorFor("maintenance", { ...noDiag, status: 503 });
  assert.ok(b.message.includes("HTTP 503"));
});

test("homeErrorFor: antibot", () => {
  assert.equal(homeErrorFor("antibot", { ...noDiag, status: 403 }).code, "antibot");
  const e = homeErrorFor("antibot", noDiag);
  assert.equal(e.code, "antibot");
  assert.ok(e.message.includes("No se envió tu clave"));
});

test("homeErrorFor: nunca blocked y muestra la ruta del diagnóstico solo si existe", () => {
  for (const v of ["antibot", "maintenance", "degraded"] as const) {
    assert.notEqual(homeErrorFor(v, noDiag).code, "blocked");
    assert.ok(
      homeErrorFor(v, { ...noDiag, diagnosticPath: ".bank-sync/diagnostics/x" }).message.includes(
        ".bank-sync/diagnostics/x",
      ),
    );
    assert.ok(!homeErrorFor(v, noDiag).message.includes("Diagnóstico"));
  }
});

test("visibleWithin", async () => {
  assert.equal(await visibleWithin({ waitFor: () => Promise.resolve() }, 10), true);
  assert.equal(await visibleWithin({ waitFor: () => Promise.reject(new Error("t")) }, 10), false);
});

test("visibleWithin passes state and timeout to waitFor", async () => {
  let seen: { state: string; timeout: number } | null = null;
  await visibleWithin(
    {
      waitFor: (o) => {
        seen = o;
        return Promise.resolve();
      },
    },
    1234,
  );
  assert.deepEqual(seen, { state: "visible", timeout: 1234 });
});

test("visibleWithin really waits for a late waitFor", async () => {
  const late = (ok: boolean) => ({
    waitFor: () =>
      new Promise<void>((res, rej) => setTimeout(() => (ok ? res() : rej(new Error("t"))), 20)),
  });
  assert.equal(await visibleWithin(late(true), 1000), true);
  assert.equal(await visibleWithin(late(false), 1000), false);
});

test("site.ts has no isVisible({ timeout }) (Playwright ignores it)", async () => {
  const src = await readFile(new URL("./site.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /isVisible\(\s*\{[^}]*timeout/);
  assert.ok(FALABELLA.timeouts.cookiesBanner > 0);
  assert.ok(FALABELLA.timeouts.moreProducts > 0);
});

test("guardPreSubmit con onFail", async () => {
  let seen = "";
  await assert.rejects(
    guardPreSubmit(
      () => Promise.reject(timeout()),
      () => Promise.resolve("texto del body"),
      (t) => {
        seen = t;
        return Promise.resolve(".bank-sync/diagnostics/y");
      },
    ),
    (e: unknown) => e instanceof BankSyncError && e.message.includes(".bank-sync/diagnostics/y"),
  );
  assert.equal(seen, "texto del body");
  await assert.rejects(
    guardPreSubmit(
      () => Promise.reject(timeout()),
      empty,
      () => Promise.reject(new Error("disco")),
    ),
    (e: unknown) =>
      e instanceof BankSyncError && e.code === "antibot" && !e.message.includes("Diagnóstico"),
  );
});
