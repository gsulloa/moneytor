// Firma SCA de Wise: RSA PKCS#1 v1.5 + SHA-256 sobre el one-time token, en base64.
import { createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { BankSyncError } from "../../core/errors.ts";

const BAD_KEY =
  "La clave de --private-key no es una clave privada RSA en formato PEM sin contraseña.";

export function loadSigningKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new BankSyncError("config", BAD_KEY);
  }
  if (key.asymmetricKeyType !== "rsa") throw new BankSyncError("config", BAD_KEY);
  return key;
}

export function signOneTimeToken(ott: string, key: KeyObject): string {
  return sign("sha256", Buffer.from(ott, "ascii"), key).toString("base64");
}

export function scaMissingKeyMessage(currency: string): string {
  return [
    `Wise exige autenticación reforzada (SCA) para leer el extracto de ${currency} y no indicaste una clave privada. No se escribió nada.`,
    "1. Genera un par de claves fuera del repo:",
    "   mkdir -p ~/.wise && openssl genrsa -out ~/.wise/private.pem 2048 && chmod 600 ~/.wise/private.pem",
    "   openssl rsa -pubout -in ~/.wise/private.pem -out ~/.wise/public.pem",
    '2. Sube ~/.wise/public.pem en Wise (Configuración → Tokens de API → Administrar claves públicas / "Manage public keys").',
    "3. Vuelve a correr con --private-key ~/.wise/private.pem (o WISE_PRIVATE_KEY_PATH).",
    "Guía: docs/bank-sync.md, sección Wise.",
  ].join("\n");
}
