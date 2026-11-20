// Preflight de Chromium (Playwright) para la agenda (#126). Puro: los efectos se inyectan.
import { BIN, playwrightCliPath } from "./constants.ts";
import type { Notification } from "./notify.ts";
import type { Cmd } from "./plist.ts";

export type ChromiumProbe = {
  /** Valor efectivo de PLAYWRIGHT_BROWSERS_PATH. */
  browsersPath: string;
  /** chromium.executablePath() de Playwright (no verifica que exista). */
  executablePath(): Promise<string>;
  exists(path: string): boolean;
};

export type ChromiumCheck =
  | { present: true; path: string }
  | { present: false; path: string; error: null }
  | { present: false; path: null; error: string };

export type InstallAttempt = { ok: true } | { ok: false; detail: string };

export type EnsureChromiumResult =
  | { status: "present"; path: string }
  | { status: "installed"; path: string; version: string }
  | { status: "failed"; message: string };

function errMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.split("\n")[0] ?? m;
}

export async function checkChromium(probe: ChromiumProbe): Promise<ChromiumCheck> {
  let path: string;
  try {
    path = await probe.executablePath();
  } catch (e) {
    return { present: false, path: null, error: errMessage(e) };
  }
  if (probe.exists(path)) return { present: true, path };
  return { present: false, path, error: null };
}

export function chromiumRevision(executablePath: string): string | null {
  return /chromium-(\d+)/.exec(executablePath)?.[1] ?? null;
}

export function playwrightInstallCmd(nodePath: string, repoRoot: string, browsersPath: string): Cmd {
  return {
    cmd: BIN.env,
    args: [`PLAYWRIGHT_BROWSERS_PATH=${browsersPath}`, nodePath, playwrightCliPath(repoRoot), "install", "chromium"],
  };
}

/** Un solo intento de instalación como máximo; nunca reintenta. */
export async function ensureChromium(d: {
  probe: ChromiumProbe;
  prepareDir: () => void;
  install: () => Promise<InstallAttempt>;
  log: (text: string) => void;
}): Promise<EnsureChromiumResult> {
  const c = await checkChromium(d.probe);
  if (c.present) return { status: "present", path: c.path };
  if (c.path === null) {
    return {
      status: "failed",
      message: `No se pudo ubicar Chromium de Playwright (${c.error}). Corre pnpm install.`,
    };
  }
  d.log(`Falta Chromium en ${c.path}; se instala una vez en ${d.probe.browsersPath} (playwright install chromium).`);
  try {
    d.prepareDir();
  } catch (e) {
    return { status: "failed", message: `No se pudo crear ${d.probe.browsersPath}: ${errMessage(e)}.` };
  }
  let r: InstallAttempt;
  try {
    r = await d.install();
  } catch (e) {
    r = { ok: false, detail: errMessage(e) };
  }
  if (!r.ok) return { status: "failed", message: `No se pudo reinstalar Chromium (${r.detail}).` };
  if (!d.probe.exists(c.path)) {
    return {
      status: "failed",
      message: `playwright install terminó, pero Chromium sigue faltando en ${c.path}.`,
    };
  }
  const version = chromiumRevision(c.path) ?? "?";
  d.log(`Chromium reinstalado (v${version})`);
  return { status: "installed", path: c.path, version };
}

export function describeChromium(c: ChromiumCheck): string {
  if (c.present) return `Chromium (Playwright): presente (v${chromiumRevision(c.path) ?? "?"}) en ${c.path}`;
  if (c.path !== null) {
    return `ATENCIÓN: falta Chromium en ${c.path}; la próxima corrida lo reinstala sola (o corre pnpm bank-sync:schedule install).`;
  }
  return `ATENCIÓN: no se pudo verificar Chromium (${c.error}). Corre pnpm install.`;
}

export function chromiumFailedNotification(): Notification {
  return {
    title: "moneytor · bank-sync",
    message: "Falta Chromium y no se pudo reinstalar solo. Corre pnpm bank-sync:schedule install en una terminal.",
    sound: false,
  };
}
