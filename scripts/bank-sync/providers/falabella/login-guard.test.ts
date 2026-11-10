import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { guardPreSubmit } from "./site.ts";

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
