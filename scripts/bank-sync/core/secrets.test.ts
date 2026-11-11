import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveParams } from "./params.ts";
import { createSecretScrubber, scrubSecretsJson } from "./secrets.ts";

test("una glosa con nombre y RUT se loguea tal cual", () => {
  const scrubber = createSecretScrubber();
  scrubber.addSecret("hunter22xyz");
  const s =
    "TRANSF. DE JUANA PEREZ SOTO 12.345.678-9 cta 000123454321 juana@example.com IBAN ES91 2100 0418 4502 0005 4242";
  assert.equal(scrubber.text(s), s);
  const obj = {
    glosa: s,
    rut: "12.345.678-9",
    nombre: "Juana",
    numeroCuenta: 123456789012,
    holder: { name: "Juana" },
  };
  assert.deepEqual(scrubber.json(obj), obj);
});

test("una contraseña registrada como secreto se sigue ocultando", async () => {
  const scrubber = createSecretScrubber();
  const noop = () => {};
  const log = { info: noop, warn: noop, error: noop, debug: noop };
  const spec = {
    name: "password",
    flag: "--password",
    env: "TEST_PASSWORD",
    secret: true,
    required: true,
    description: "Clave",
  };
  const creds = await resolveParams(
    [spec],
    {},
    {
      env: { TEST_PASSWORD: "hunter22xyz" } as unknown as NodeJS.ProcessEnv,
      scrubber,
      log,
      promptHidden: async () => "",
      promptText: async () => "",
      isTty: false,
    },
  );
  assert.equal(creds.password, "hunter22xyz");
  assert.equal(scrubber.text("login falló con HUNTER22xyz"), "login falló con ***");
  assert.deepEqual(scrubber.json({ detalle: "clave hunter22xyz" }), { detalle: "clave ***" });
});

test("claves secretas en JSON y bigint", () => {
  const out = scrubSecretsJson(
    {
      password: "x",
      Authorization: "Bearer abc",
      cookie: "a=b",
      sessionStorage: { k: "v" },
      nested: [{ access_token: "t", note: "ok" }],
      amount: BigInt(15),
      email: "juana@example.com",
    },
    [],
  );
  assert.deepEqual(out, {
    password: "***",
    Authorization: "***",
    cookie: "***",
    sessionStorage: "***",
    nested: [{ access_token: "***", note: "ok" }],
    amount: "15",
    email: "juana@example.com",
  });
});

test("valores de menos de 4 caracteres no se registran", () => {
  const scrubber = createSecretScrubber();
  scrubber.addSecret("abc");
  assert.equal(scrubber.text("abc"), "abc");
});
