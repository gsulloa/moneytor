// Refresh token de Gmail en el Llavero de macOS; el token solo viaja por stdin de `security -i`. Runner inyectado.
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import type { Cmd } from "../../bank-sync/schedule/plist.ts";
import { BIN } from "../../bank-sync/schedule/constants.ts";
import type { ReceiptsRunner } from "./system.ts";

export const KEYCHAIN_SERVICE = "moneytor.receipts-sync.gmail";
export const KEYCHAIN_ACCOUNT = "refresh_token";
export const KEYCHAIN_LABEL = "moneytor receipts-sync · Gmail";
export const KEYCHAIN_NOT_FOUND = 44;
export const AUTH_HINT = "Ejecuta `pnpm receipts-sync auth`.";

const TOKEN_RE = /^[A-Za-z0-9._~/+-]+$/;

export function findTokenCmd(withValue: boolean): Cmd {
  const args = ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT];
  if (withValue) args.push("-w");
  return { cmd: BIN.security, args };
}

/** Línea para `security -i` (termina en salto de línea). */
export function addTokenScript(token: string): string {
  if (!TOKEN_RE.test(token)) {
    throw new BankSyncError(
      "auth",
      "Google devolvió un token con un formato inesperado; no se guardó.",
    );
  }
  return `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -l "${KEYCHAIN_LABEL}" -w "${token}"\n`;
}

export async function readRefreshToken(runner: ReceiptsRunner): Promise<string> {
  const r = await runner.run(findTokenCmd(true));
  const token = r.stdout.replace(/\r?\n$/, "");
  if (r.code === KEYCHAIN_NOT_FOUND || (r.code === 0 && token === "")) {
    throw new BankSyncError("auth", `No hay autorización de Gmail guardada. ${AUTH_HINT}`);
  }
  if (r.code !== 0) {
    throw new BankSyncError("config", `No se pudo leer el Llavero (código ${r.code}).`);
  }
  return token;
}

export async function saveRefreshToken(runner: ReceiptsRunner, token: string): Promise<void> {
  const script = addTokenScript(token);
  const saved = await runner.runWithInput({ cmd: BIN.security, args: ["-i"] }, script);
  if (saved.code !== 0) {
    throw new BankSyncError("config", `No se pudo guardar en el Llavero (código ${saved.code}).`);
  }
  const check = await runner.run(findTokenCmd(false));
  if (check.code !== 0) {
    throw new BankSyncError("config", `No se pudo guardar en el Llavero (código ${check.code}).`);
  }
}
