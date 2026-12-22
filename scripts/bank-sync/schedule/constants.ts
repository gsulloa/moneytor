// Constantes del agendador (LaunchAgent de macOS). Puro.
import { join } from "node:path";

export const LAUNCHD_LABEL = "cl.moneytor.bank-sync";
export const SCHEDULABLE_PROVIDERS = ["bancochile", "falabella", "santander-es", "wise"] as const;
export type SchedulableProviderId = (typeof SCHEDULABLE_PROVIDERS)[number];
export const SCHEDULE_LABELS: Record<SchedulableProviderId, string> = {
  bancochile: "Banco de Chile",
  falabella: "Banco Falabella",
  "santander-es": "Santander España",
  wise: "Wise",
};
export function isSchedulableProvider(v: string): v is SchedulableProviderId {
  return (SCHEDULABLE_PROVIDERS as readonly string[]).includes(v);
}

export type BrowserMode = "headless" | "headful";
/**
 * Ambos bancos se agendan con ventana visible: Falabella bloquea (403) a Chromium sin ventana y
 * Banco de Chile puede pedir captcha (Incapsula), que solo un humano puede resolver.
 */
export const DEFAULT_MODES: Record<SchedulableProviderId, BrowserMode> = {
  bancochile: "headful",
  falabella: "headful",
  "santander-es": "headful",
  wise: "headful",
};
/** Defaults que `install` guardaba completos en schedule.json antes de `modesVersion: 2` (#63). */
export const LEGACY_DEFAULT_MODES: Record<SchedulableProviderId, BrowserMode> = {
  bancochile: "headless",
  falabella: "headful",
  "santander-es": "headful",
  wise: "headful",
};
/** Proveedores que corren con --launch-chrome (Google Chrome con ventana y perfil dedicado; Santander España y Wise), no con Chromium de Playwright. */
export const LAUNCH_CHROME_SCHEDULED: readonly SchedulableProviderId[] = ["santander-es", "wise"];
/** Lo que agenda `install` sin --providers. Wise es opt-in: exige un primer login manual con --launch-chrome --link. */
export const DEFAULT_PROVIDERS: readonly SchedulableProviderId[] = ["bancochile", "falabella", "santander-es"];
/** Proveedores que corren una vez al día por defecto (si schedule.json no dice otra cosa). */
export const DEFAULT_ONCE_DAILY: readonly SchedulableProviderId[] = ["wise"];
export const ONCE_DAILY_TIME_ZONE = "America/Santiago";

export const DEFAULT_TIMES = "09:30,21:00";
export const MAX_TIMES_PER_DAY = 4;
export const DEFAULT_KEEP_DAYS = 14;
export const CHILD_TIMEOUT_MS = 15 * 60_000;
export const LAUNCHD_LOG_MAX_BYTES = 1_000_000;
export const BIN = {
  launchctl: "/bin/launchctl",
  security: "/usr/bin/security",
  osascript: "/usr/bin/osascript",
  env: "/usr/bin/env",
} as const;
export const CHROMIUM_INSTALL_TIMEOUT_MS = 5 * 60_000;
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

export type SchedulePaths = {
  dir: string;
  config: string;
  state: string;
  lock: string;
  logsDir: string;
  launchdOut: string;
  launchdErr: string;
  plist: string;
};

export function schedulePaths(repoRoot: string, home: string): SchedulePaths {
  const dir = join(repoRoot, ".bank-sync");
  const logsDir = join(dir, "logs");
  return {
    dir,
    config: join(dir, "schedule.json"),
    state: join(dir, "state.json"),
    lock: join(dir, "run.lock"),
    logsDir,
    launchdOut: join(logsDir, "launchd.out.log"),
    launchdErr: join(logsDir, "launchd.err.log"),
    plist: join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`),
  };
}

export function tsxCliPath(repoRoot: string): string {
  return join(repoRoot, "node_modules/tsx/dist/cli.mjs");
}
export function playwrightCliPath(repoRoot: string): string {
  return join(repoRoot, "node_modules/playwright/cli.js");
}
export const SCHEDULE_ENTRY = "scripts/bank-sync/schedule/cli.ts";
export const SYNC_ENTRY = "scripts/bank-sync/cli.ts";
