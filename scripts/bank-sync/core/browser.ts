// Playwright con import dinámico: los proveedores sin navegador no lo necesitan.
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { classifyConnectError, notListeningMessage } from "./connect.ts";
import { BankSyncError } from "./errors.ts";
import {
  LAUNCH_PROFILE_SUBDIR,
  isProfileInUseError,
  launchChromeExecutable,
  launchChromeOptions,
  launchChromeProfileDir,
} from "./launch-chrome.ts";
import type { BrowserSession, Logger, ProviderId } from "./provider.ts";

export type BrowserHandle = {
  session: BrowserSession;
  saveSession(): Promise<void>;
  close(opts: { saveSession: boolean }): Promise<void>;
};

async function loadPlaywright(): Promise<typeof import("playwright")> {
  try {
    return await import("playwright");
  } catch {
    throw new BankSyncError("config", "Playwright no está instalado. Ejecuta pnpm install.");
  }
}

/** Se conecta por CDP al Chrome del usuario (abierto con `pnpm bank-sync chrome`). Sin evasión. */
export async function connectBrowser(opts: { url: string; log: Logger }): Promise<BrowserHandle> {
  const pw = await loadPlaywright();
  let browser;
  try {
    browser = await pw.chromium.connectOverCDP(opts.url, {
      noDefaults: true,
      isLocal: true,
      timeout: 10_000,
    });
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
    if (classifyConnectError(msg) === "not_listening") {
      throw new BankSyncError("config", notListeningMessage(opts.url, process.platform));
    }
    throw new BankSyncError(
      "config",
      `No se pudo conectar a Chrome en ${opts.url}: ${msg}. Revisa que sea el puerto de depuración que abrió \`pnpm bank-sync chrome\`.`,
    );
  }
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close();
    throw new BankSyncError(
      "config",
      "El Chrome conectado no tiene una ventana normal abierta. Abre una ventana (no de incógnito) y vuelve a correr.",
    );
  }
  const page = await context.newPage();
  opts.log.info(
    `Conectado a tu Chrome en ${opts.url}: el script usa una pestaña nueva y la cierra al terminar.`,
  );
  return {
    session: { context, page },
    saveSession: async () => {},
    // En connectOverCDP, Browser.close() solo cierra el WebSocket CDP (playwright-core 1.65:
    // browserProcess.close = transport.closeAndWait). No cierra Chrome ni otras pestañas. Nunca
    // llamar context.close(): es el contexto del usuario. Lo verifica core/connect.playwright.ts.
    async close() {
      try {
        if (!page.isClosed()) await page.close();
      } catch {
        // el usuario pudo cerrarla
      } finally {
        await browser.close();
      }
    },
  };
}

export async function launchBrowser(opts: {
  headful: boolean;
  sessionFile: string | null;
  log: Logger;
}): Promise<BrowserHandle> {
  const pw = await loadPlaywright();
  let browser;
  try {
    browser = await pw.chromium.launch({ headless: !opts.headful });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("Executable doesn't exist")) {
      throw new BankSyncError(
        "config",
        `Falta Chromium para Playwright en ${process.env.PLAYWRIGHT_BROWSERS_PATH ?? "la ruta por defecto"}. Ejecuta: PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium (o pnpm bank-sync:schedule install).`,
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

/** Abre el Google Chrome instalado con un perfil persistente dedicado y ventana visible. Sin evasión. */
export async function launchInstalledChrome(opts: {
  providerId: ProviderId;
  log: Logger;
  home?: string;
  platform?: NodeJS.Platform;
}): Promise<BrowserHandle> {
  const home = opts.home ?? homedir();
  const executablePath = launchChromeExecutable(opts.platform ?? process.platform);
  if (!existsSync(executablePath)) {
    throw new BankSyncError(
      "config",
      "No se encontró Google Chrome en /Applications. Instálalo o usa --connect.",
    );
  }
  const profileDir = launchChromeProfileDir(home, opts.providerId);
  await mkdir(join(home, ".bank-sync"), { recursive: true, mode: 0o700 });
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  await chmod(profileDir, 0o700);
  const pw = await loadPlaywright();
  let context;
  try {
    context = await pw.chromium.launchPersistentContext(
      profileDir,
      launchChromeOptions(executablePath),
    );
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
    if (isProfileInUseError(msg)) {
      throw new BankSyncError(
        "config",
        `El perfil ~/${LAUNCH_PROFILE_SUBDIR}/${opts.providerId} ya está abierto en otra ventana de Chrome. Ciérrala y vuelve a correr.`,
      );
    }
    throw new BankSyncError("config", `No se pudo abrir Google Chrome: ${msg}`);
  }
  const page = context.pages()[0] ?? (await context.newPage());
  opts.log.info(
    `Chrome abierto por el script con el perfil ~/${LAUNCH_PROFILE_SUBDIR}/${opts.providerId}. Inicia sesión a mano en esa ventana si te lo pide.`,
  );
  return {
    session: { context, page },
    saveSession: async () => {},
    async close() {
      await context.close().catch(() => undefined);
    },
  };
}
