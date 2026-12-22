// Contexto que el core entrega a los proveedores (helpers de navegador, pausas, 2FA, capturas).
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { connectBrowser, launchBrowser, launchInstalledChrome } from "./browser.ts";
import type { BrowserHandle } from "./browser.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { BankSyncError } from "./errors.ts";
import type { BankSyncEvent } from "./events.ts";
import { resolveBrowserMode } from "./launch-chrome.ts";
import type { Capture, DateRange, Logger, ProviderContext, ProviderId } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

function safeMtime(path: string): Date | null {
  try {
    return statSync(path).mtime;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createProviderContext(opts: {
  providerId: ProviderId;
  range: DateRange;
  headful: boolean;
  connect: string | null;
  launchChrome: boolean;
  includePending: boolean;
  saveSession: boolean;
  repoRoot: string;
  log: Logger;
  capture: Capture;
  diagnostics?: Diagnostics;
  scrubber: SecretScrubber;
  emit?: (e: BankSyncEvent) => void;
  promptHidden?: (question: string) => Promise<string>;
  promptText?: (question: string) => Promise<string>;
}): {
  ctx: ProviderContext;
  dispose(opts: { success: boolean }): Promise<void>;
  persistSession(): Promise<void>;
  isBrowserOpen(): boolean;
} {
  const mode = resolveBrowserMode({ connect: opts.connect, launchChrome: opts.launchChrome });
  let handle: Promise<BrowserHandle> | null = null;
  let disposed = false;
  const sessionFile = opts.saveSession && mode === "playwright"
    ? join(opts.repoRoot, ".bank-sync/sessions", `${opts.providerId}.json`)
    : null;
  const restoredSession = mode === "playwright" && sessionFile !== null && existsSync(sessionFile);

  const restoredSessionSavedAt = restoredSession && sessionFile ? safeMtime(sessionFile) : null;

  const ctx: ProviderContext = {
    providerId: opts.providerId,
    range: opts.range,
    headful: opts.headful || mode !== "playwright",
    connected: mode === "connect",
    launchedChrome: mode === "launch-chrome",
    includePending: opts.includePending,
    restoredSession,
    restoredSessionSavedAt,
    diagnostics: opts.diagnostics,
    log: opts.log,
    capture: opts.capture,
    secret: (...values) => opts.scrubber.addSecret(...values),
    ...(opts.promptHidden ? { promptHidden: opts.promptHidden } : {}),
    ...(opts.promptText ? { promptText: opts.promptText } : {}),
    async browser() {
      if (!handle) {
        switch (mode) {
          case "connect":
            handle = connectBrowser({ url: opts.connect as string, log: opts.log });
            break;
          case "launch-chrome":
            handle = launchInstalledChrome({ providerId: opts.providerId, log: opts.log });
            break;
          case "playwright":
            handle = launchBrowser({ headful: opts.headful, sessionFile, log: opts.log });
            break;
        }
      }
      return (await handle).session;
    },
    async humanPause(minMs = 800, maxMs = 2000) {
      await sleep(minMs + Math.random() * Math.max(0, maxMs - minMs));
    },
    async waitForHuman({ message, done, timeoutMs = 120_000, pollMs = 2_000, kind }) {
      const seconds = Math.round(timeoutMs / 1000);
      opts.log.info(`${message} (esperando hasta ${seconds} s)`);
      opts.emit?.({
        v: 1,
        type: "waiting_human",
        provider: opts.providerId,
        kind: kind ?? "manual",
        timeoutSec: seconds,
      });
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await done()) return;
        await sleep(pollMs);
      }
      if (await done()) return;
      throw new BankSyncError(
        "second_factor",
        mode === "connect"
          ? `Se agotó la espera (${seconds} s) del paso manual. Complétalo en tu Chrome y vuelve a correr.`
          : mode === "launch-chrome"
            ? `Se agotó la espera (${seconds} s) del inicio de sesión en la ventana de Chrome que abrió el script. No se reintenta: vuelve a correr cuando quieras intentarlo otra vez.`
            : `Se agotó la espera (${seconds} s) del paso manual. Vuelve a intentar con --headful y complétalo en el navegador.`,
      );
    },
  };

  return {
    ctx,
    async persistSession() {
      if (!opts.saveSession || !handle || disposed) return;
      try {
        const h = await handle;
        await h.saveSession();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        opts.log.warn(`No se pudo guardar la sesión del navegador: ${msg}`);
      }
    },
    isBrowserOpen() {
      return handle !== null && !disposed;
    },
    async dispose({ success }) {
      if (disposed) return;
      disposed = true;
      if (handle) {
        const h = await handle.catch(() => null);
        if (h) await h.close({ saveSession: opts.saveSession && success });
      }
    },
  };
}
