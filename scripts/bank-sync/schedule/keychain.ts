// Credenciales en el Llavero de macOS vía /usr/bin/security. Nunca se loguea ni devuelve stdout en errores.
import { BIN, SCHEDULE_LABELS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { Cmd } from "./plist.ts";
import type { SystemRunner } from "./system.ts";

export type CredentialField = {
  account: "rut" | "password";
  env: string;
  label: string;
  secret: boolean;
};

function fields(p: SchedulableProviderId, envPrefix: string): CredentialField[] {
  const name = SCHEDULE_LABELS[p];
  return [
    { account: "rut", env: `${envPrefix}_RUT`, label: `moneytor bank-sync · ${name} (RUT)`, secret: false },
    {
      account: "password",
      env: `${envPrefix}_PASSWORD`,
      label: `moneytor bank-sync · ${name} (clave)`,
      secret: true,
    },
  ];
}

export const CREDENTIAL_FIELDS: Record<SchedulableProviderId, CredentialField[]> = {
  bancochile: fields("bancochile", "BANCOCHILE"),
  falabella: fields("falabella", "FALABELLA"),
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
  | { ok: true; env: Record<string, string>; secrets: string[]; pii: string[] }
  | { ok: false; reason: "missing"; missing: string[] }
  | { ok: false; reason: "keychain_error"; exitCode: number };

export async function readCredentials(
  runner: SystemRunner,
  p: SchedulableProviderId,
): Promise<CredentialsResult> {
  const env: Record<string, string> = {};
  const secrets: string[] = [];
  const pii: string[] = [];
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
    (f.secret ? secrets : pii).push(value);
  }
  if (missing.length > 0) return { ok: false, reason: "missing", missing };
  return { ok: true, env, secrets, pii };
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
