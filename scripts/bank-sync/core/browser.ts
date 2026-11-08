// Playwright con import dinámico: los proveedores sin navegador no lo necesitan.
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { BankSyncError } from "./errors.ts";
import type { BrowserSession, Logger } from "./provider.ts";

export type BrowserHandle = {
  session: BrowserSession;
  saveSession(): Promise<void>;
  close(opts: { saveSession: boolean }): Promise<void>;
};

export async function launchBrowser(opts: {
  headful: boolean;
  sessionFile: string | null;
  log: Logger;
}): Promise<BrowserHandle> {
  let pw: typeof import("playwright");
  try {
    pw = await import("playwright");
  } catch {
    throw new BankSyncError("config", "Playwright no está instalado. Ejecuta pnpm install.");
  }
  let browser;
  try {
    browser = await pw.chromium.launch({ headless: !opts.headful });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("Executable doesn't exist")) {
      throw new BankSyncError(
        "config",
        "Falta Chromium para Playwright. Ejecuta: pnpm exec playwright install chromium",
      );
    }
    throw e;
  }
  const storageState =
    opts.sessionFile && existsSync(opts.sessionFile) ? opts.sessionFile : undefined;
  const context = await browser.newContext({
    locale: "es-CL",
    timezoneId: "America/Santiago",
    storageState,
  });
  const page = await context.newPage();
  const save = async (): Promise<void> => {
    if (!opts.sessionFile) return;
    const state = await context.storageState();
    await mkdir(dirname(opts.sessionFile), { recursive: true, mode: 0o700 });
    await writeFile(opts.sessionFile, JSON.stringify(state), { mode: 0o600 });
    await chmod(opts.sessionFile, 0o600);
    opts.log.info("Sesión del navegador guardada (permisos 0600).");
  };
  return {
    session: { context, page },
    saveSession: save,
    async close({ saveSession }) {
      try {
        if (saveSession) await save();
      } finally {
        await browser.close();
      }
    },
  };
}
