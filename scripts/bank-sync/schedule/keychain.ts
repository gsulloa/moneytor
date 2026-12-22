// Credenciales en el Llavero de macOS vía /usr/bin/security. Nunca se loguea ni devuelve stdout en errores.
import { BIN, SCHEDULE_LABELS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { Cmd } from "./plist.ts";
import type { SystemRunner } from "./system.ts";

export type CredentialField = {
  account: "rut" | "password" | "doc_type" | "document";
  env: string;
  label: string;
  secret: boolean;
  /** «el RUT», «la clave»… para los mensajes de error. */
  what: string;
  /** Línea que `install` imprime antes de llamar a `security` para este campo. */
  hint: string;
};

function fields(p: SchedulableProviderId, envPrefix: string): CredentialField[] {
  const name = SCHEDULE_LABELS[p];
  return [
    {
      account: "rut",
      env: `${envPrefix}_RUT`,
      label: `moneytor bank-sync · ${name} (RUT)`,
      secret: false,
      what: "el RUT",
      hint: "Escribe el RUT cuando security pida «password data for new item» (dos veces).",
    },
    {
      account: "password",
      env: `${envPrefix}_PASSWORD`,
      label: `moneytor bank-sync · ${name} (clave)`,
      secret: true,
      what: "la clave",
      hint: "Ahora escribe la clave (dos veces).",
    },
  ];
}

const SANTANDER_ES_FIELDS: CredentialField[] = [
  {
    account: "doc_type",
    env: "SANTANDER_ES_DOC_TYPE",
    label: "moneytor bank-sync · Santander España (tipo de documento)",
    secret: false,
    what: "el tipo de documento",
    hint: "Escribe el tipo de documento tal como aparece en el login de Santander (p. ej. NIF) cuando security pida «password data for new item» (dos veces).",
  },
  {
    account: "document",
    env: "SANTANDER_ES_DOCUMENT",
    label: "moneytor bank-sync · Santander España (documento)",
    secret: false,
    what: "el documento",
    hint: "Ahora escribe el número de documento (dos veces).",
  },
  {
    account: "password",
    env: "SANTANDER_ES_PASSWORD",
    label: "moneytor bank-sync · Santander España (clave)",
    secret: true,
    what: "la clave",
    hint: "Ahora escribe la clave de acceso (dos veces).",
  },
];

export const CREDENTIAL_FIELDS: Record<SchedulableProviderId, CredentialField[]> = {
  bancochile: fields("bancochile", "BANCOCHILE"),
  falabella: fields("falabella", "FALABELLA"),
  "santander-es": SANTANDER_ES_FIELDS,
  // Wise no guarda credenciales: el usuario inicia sesión en la ventana.
  wise: [],
};

/** Qué credenciales guarda `install` por proveedor (para las preguntas). */
export const CREDENTIAL_SUMMARY: Record<SchedulableProviderId, string> = {
  bancochile: "RUT y clave",
  falabella: "RUT y clave",
  "santander-es": "tipo de documento, documento y clave",
  wise: "nada (inicias sesión en la ventana de Chrome)",
};

export function keychainService(p: SchedulableProviderId): string {
  return `moneytor.bank-sync.${p}`;
}

export function findArgs(
  p: SchedulableProviderId,
  account: CredentialField["account"],
  withValue: boolean,
): Cmd {
  return {
    cmd: BIN.security,
    args: ["find-generic-password", "-s", keychainService(p), "-a", account, ...(withValue ? ["-w"] : [])],
  };
}

/** `-w` va AL FINAL y sin valor: security lo pide por su prompt oculto (no pasa por argv ni ps). */
export function addArgs(p: SchedulableProviderId, field: CredentialField): Cmd {
  return {
    cmd: BIN.security,
    args: [
      "add-generic-password",
      "-U",
      "-s",
      keychainService(p),
      "-a",
      field.account,
      "-l",
      field.label,
      "-w",
    ],
  };
}

export function deleteArgs(p: SchedulableProviderId, account: CredentialField["account"]): Cmd {
  return {
    cmd: BIN.security,
    args: ["delete-generic-password", "-s", keychainService(p), "-a", account],
  };
}

export const KEYCHAIN_NOT_FOUND = 44;

export type CredentialsResult =
  | { ok: true; env: Record<string, string>; secrets: string[] }
  | { ok: false; reason: "missing"; missing: string[] }
  | { ok: false; reason: "keychain_error"; exitCode: number };

export async function readCredentials(
  runner: SystemRunner,
  p: SchedulableProviderId,
): Promise<CredentialsResult> {
  const env: Record<string, string> = {};
  const secrets: string[] = [];
  const missing: string[] = [];
  for (const f of CREDENTIAL_FIELDS[p]) {
    const r = await runner.run(findArgs(p, f.account, true));
    if (r.code === KEYCHAIN_NOT_FOUND) {
      missing.push(f.account);
      continue;
    }
    if (r.code !== 0) return { ok: false, reason: "keychain_error", exitCode: r.code };
    const value = r.stdout.replace(/\r?\n$/, "");
    if (value === "") {
      missing.push(f.account);
      continue;
    }
    env[f.env] = value;
    if (f.secret) secrets.push(value);
  }
  if (missing.length > 0) return { ok: false, reason: "missing", missing };
  return { ok: true, env, secrets };
}

export async function hasCredential(
  runner: SystemRunner,
  p: SchedulableProviderId,
  account: CredentialField["account"],
): Promise<boolean | "error"> {
  const r = await runner.run(findArgs(p, account, false));
  if (r.code === 0) return true;
  if (r.code === KEYCHAIN_NOT_FOUND) return false;
  return "error";
}
