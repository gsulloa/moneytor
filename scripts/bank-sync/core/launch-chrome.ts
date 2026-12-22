// Lógica pura de --launch-chrome: el script abre el Google Chrome instalado con un perfil dedicado;
// el usuario inicia sesión a mano en esa ventana. Sin flags ni scripts que oculten la automatización.
import { join } from "node:path";
import { chromeExecutable } from "./connect.ts";
import { BankSyncError } from "./errors.ts";
import type { ProviderId } from "./provider.ts";

export const LAUNCH_CHROME_FLAG = "--launch-chrome";
export const LAUNCH_CHROME_PROVIDERS: readonly ProviderId[] = ["santander-es", "wise"];
/** Relativo al HOME (no al repo). */
export const LAUNCH_PROFILE_SUBDIR = ".bank-sync/chrome-launch";

export function launchChromeProfileDir(home: string, providerId: ProviderId): string {
  return join(home, ".bank-sync", "chrome-launch", providerId);
}

export function launchChromeExecutable(platform: NodeJS.Platform): string {
  const exe = platform === "darwin" ? chromeExecutable("darwin") : null;
  if (!exe) {
    throw new BankSyncError(
      "config",
      "--launch-chrome solo funciona en macOS (usa el Google Chrome de /Applications). Usa --connect.",
    );
  }
  return exe;
}

export type LaunchChromeOptions = { headless: false; executablePath: string };

/** Exactamente estas dos opciones; nada más. */
export function launchChromeOptions(executablePath: string): LaunchChromeOptions {
  return { headless: false, executablePath };
}

export type BrowserMode = "connect" | "launch-chrome" | "playwright";

export function resolveBrowserMode(o: {
  connect: string | null;
  launchChrome: boolean;
}): BrowserMode {
  if (o.connect !== null && o.launchChrome) {
    throw new BankSyncError("usage", "--connect y --launch-chrome no se combinan.");
  }
  if (o.connect !== null) return "connect";
  if (o.launchChrome) return "launch-chrome";
  return "playwright";
}

export function launchChromeConflict(o: {
  providerId: ProviderId;
  launchChrome: boolean;
  connect: string | null;
  headful: boolean;
  saveSession: boolean;
}): string | null {
  if (!o.launchChrome) return null;
  if (!LAUNCH_CHROME_PROVIDERS.includes(o.providerId)) {
    return `--launch-chrome solo está disponible para ${LAUNCH_CHROME_PROVIDERS.join(", ")}.`;
  }
  if (o.connect !== null) {
    return "--launch-chrome no se combina con --connect: elige uno de los dos modos.";
  }
  if (o.headful) {
    return "--launch-chrome no se combina con --headful: la ventana de Chrome ya es visible. Quita --headful.";
  }
  if (o.saveSession) {
    return "--launch-chrome no se combina con --save-session: la sesión queda en el perfil ~/.bank-sync/chrome-launch/<proveedor>. Quita --save-session.";
  }
  return null;
}

export function isProfileInUseError(message: string): boolean {
  return /ProcessSingleton|SingletonLock|profile (directory )?(is )?(already )?in use|user data directory is already in use/i.test(
    message,
  );
}
