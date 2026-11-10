import assert from "node:assert/strict";
import { test } from "node:test";
import { addArgs, CREDENTIAL_FIELDS, deleteArgs, findArgs, hasCredential, readCredentials } from "./keychain.ts";
import { createFakeRunner } from "./test-helpers.ts";

test("args exactos de security", () => {
  assert.deepEqual(findArgs("bancochile", "rut", true), {
    cmd: "/usr/bin/security",
    args: ["find-generic-password", "-s", "moneytor.bank-sync.bancochile", "-a", "rut", "-w"],
  });
  assert.deepEqual(findArgs("falabella", "password", false).args, [
    "find-generic-password",
    "-s",
    "moneytor.bank-sync.falabella",
    "-a",
    "password",
  ]);
  assert.deepEqual(deleteArgs("falabella", "rut").args, [
    "delete-generic-password",
    "-s",
    "moneytor.bank-sync.falabella",
    "-a",
    "rut",
  ]);
});

test("addArgs termina en -w sin valor", () => {
  const [rut, password] = CREDENTIAL_FIELDS.bancochile;
  const a = addArgs("bancochile", password);
  assert.equal(a.args.at(-1), "-w");
  assert.deepEqual(a.args.slice(0, 6), [
    "add-generic-password",
    "-U",
    "-s",
    "moneytor.bank-sync.bancochile",
    "-a",
    "password",
  ]);
  assert.ok(a.args.includes("moneytor bank-sync · Banco de Chile (clave)"));
  assert.equal(addArgs("bancochile", rut).args.at(-1), "-w");
});

const values: Record<string, string> = { rut: "12345678-9\n", password: "s3cr3t!\n" };
const respondOk = (c: { args: string[] }) => ({ stdout: values[c.args[4]] ?? "" });

test("readCredentials ok", async () => {
  const r = await readCredentials(createFakeRunner(respondOk), "bancochile");
  assert.deepEqual(r, {
    ok: true,
    env: { BANCOCHILE_RUT: "12345678-9", BANCOCHILE_PASSWORD: "s3cr3t!" },
    secrets: ["s3cr3t!"],
    pii: ["12345678-9"],
  });
});

test("readCredentials: falta password", async () => {
  const runner = createFakeRunner((c) =>
    c.args[4] === "password" ? { code: 44 } : respondOk(c),
  );
  assert.deepEqual(await readCredentials(runner, "bancochile"), {
    ok: false,
    reason: "missing",
    missing: ["password"],
  });
});

test("readCredentials: error de llavero", async () => {
  const runner = createFakeRunner(() => ({ code: 51, stdout: "secreto" }));
  const r = await readCredentials(runner, "falabella");
  assert.deepEqual(r, { ok: false, reason: "keychain_error", exitCode: 51 });
  assert.ok(!JSON.stringify(r).includes("secreto"));
});

test("readCredentials: solo recorta el salto de línea final", async () => {
  const run = (v: string) =>
    readCredentials(createFakeRunner(() => ({ stdout: v })), "bancochile");
  const a = await run("abc\n");
  assert.ok(a.ok && a.env.BANCOCHILE_PASSWORD === "abc");
  const b = await run("a b ");
  assert.ok(b.ok && b.env.BANCOCHILE_PASSWORD === "a b ");
});

test("hasCredential", async () => {
  assert.equal(await hasCredential(createFakeRunner(), "bancochile", "rut"), true);
  assert.equal(
    await hasCredential(createFakeRunner(() => ({ code: 44 })), "bancochile", "rut"),
    false,
  );
  assert.equal(
    await hasCredential(createFakeRunner(() => ({ code: 51 })), "bancochile", "rut"),
    "error",
  );
});
