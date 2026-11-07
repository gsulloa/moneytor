import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import { loadSigningKey, scaMissingKeyMessage, signOneTimeToken } from "./sca.ts";

// El par de claves se genera en memoria dentro del test; nunca se escribe a disco.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

test("firma RSA-SHA256 verificable, base64 y determinista (PKCS#8)", () => {
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const key = loadSigningKey(pem);
  const sig = signOneTimeToken("ott-123", key);
  assert.match(sig, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(signOneTimeToken("ott-123", key), sig);
  const bytes = Buffer.from(sig, "base64");
  assert.equal(verify("sha256", Buffer.from("ott-123", "ascii"), publicKey, bytes), true);
  assert.equal(verify("sha256", Buffer.from("otro", "ascii"), publicKey, bytes), false);
});

test("también carga PEM PKCS#1", () => {
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const sig = signOneTimeToken("ott-9", loadSigningKey(pem));
  assert.equal(
    verify("sha256", Buffer.from("ott-9", "ascii"), publicKey, Buffer.from(sig, "base64")),
    true,
  );
});

test("claves inválidas o no RSA lanzan config", () => {
  const isConfig = (e: unknown) => e instanceof BankSyncError && e.code === "config";
  assert.throws(() => loadSigningKey("no es pem"), isConfig);
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  assert.throws(() => loadSigningKey(ecPem), isConfig);
});

test("scaMissingKeyMessage explica cómo crear la clave", () => {
  const m = scaMissingKeyMessage("EUR");
  for (const s of [
    "openssl genrsa",
    "openssl rsa -pubout",
    "--private-key",
    "WISE_PRIVATE_KEY_PATH",
    "No se escribió nada",
  ]) {
    assert.ok(m.includes(s), s);
  }
});
