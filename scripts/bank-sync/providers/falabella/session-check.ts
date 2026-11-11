// Verificación de la sesión guardada o abierta de Banco Falabella. Distingue un error de red de Chrome
// (`chrome-error://chromewebdata/`) de una sesión vencida, y reintenta SOLO la navegación (1 vez).
// Nunca envía la clave (#96).
import { safeUrlPath } from "../../core/diagnostics.ts";
import { BankSyncError } from "../../core/errors.ts";
import { isTransientNavError } from "../../core/nav.ts";
import { FALABELLA } from "./selectors.ts";

export function isChromeErrorUrl(url: string): boolean {
  if (url.startsWith("chrome-error:")) return true;
  try {
    return new URL(url).host === "chromewebdata";
  } catch {
    return false;
  }
}

export function isBankUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const d = FALABELLA.urls.bankDomain;
    return u.hostname === d || u.hostname.endsWith(`.${d}`);
  } catch {
    return false;
  }
}

export function isNetworkNavError(e: unknown): boolean {
  if (isTransientNavError(e)) return true;
  if (e === null || typeof e !== "object") return false;
  const m = (e as { message?: unknown }).message;
  return typeof m === "string" && /net::ERR_[A-Z0-9_]+/.test(m);
}

export type SessionCheckPage = {
  url(): string;
  goto(url: string, opts: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
};
export type SessionCheckResult =
  | { kind: "logged_in" }
  | { kind: "no_session"; where: string }
  | { kind: "network_error"; where: string };

export async function checkStoredSession(
  page: SessionCheckPage,
  opts: {
    url: string;
    navTimeoutMs: number;
    waitLoggedIn: () => Promise<boolean>;
    pause: () => Promise<void>;
    log: { warn(m: string): void };
    retries?: number;
  },
): Promise<SessionCheckResult> {
  const retries = opts.retries ?? 1;
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retries;
    let navError: unknown = null;
    try {
      await page.goto(opts.url, { waitUntil: "domcontentloaded", timeout: opts.navTimeoutMs });
    } catch (e) {
      navError = e;
    }
    const url = page.url();
    const failedByNetwork =
      isChromeErrorUrl(url) || (navError !== null && isNetworkNavError(navError) && !isBankUrl(url));
    if (!failedByNetwork) {
      if (await opts.waitLoggedIn()) return { kind: "logged_in" };
      if (!isChromeErrorUrl(page.url())) return { kind: "no_session", where: safeUrlPath(page.url()) };
    }
    if (last) return { kind: "network_error", where: safeUrlPath(page.url()) };
    opts.log.warn(
      `Banco Falabella: error de red al verificar la sesión (la página quedó en ${safeUrlPath(page.url())}); se reintenta la navegación una vez. No se envía la clave.`,
    );
    await opts.pause();
  }
}

export function sessionNetworkError(where: string, connected: boolean): BankSyncError {
  return new BankSyncError(
    "network",
    `Banco Falabella: no se pudo cargar el sitio al verificar la ${connected ? "sesión abierta en tu Chrome" : "sesión guardada"} (error de red; la página quedó en ${where}), incluso tras reintentar una vez. No se envió tu clave; se reintentará en la próxima corrida.`,
  );
}
