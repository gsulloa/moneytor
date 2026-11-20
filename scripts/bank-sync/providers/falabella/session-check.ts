// Verificación de la sesión guardada o abierta de Banco Falabella. Distingue un error de red de Chrome
// (`chrome-error://chromewebdata/`) de una sesión vencida, y reintenta SOLO la navegación (1 vez).
// Nunca envía la clave (#96).
import { safeUrlPath } from "../../core/diagnostics.ts";
import { BankSyncError } from "../../core/errors.ts";
import { isTransientNavError } from "../../core/nav.ts";
import { normalizeDescription } from "../../core/text.ts";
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

export type ClientAreaMarker = keyof typeof FALABELLA.session.clientAreaMarkers;
export type SessionPageSignals = {
  url: string;
  productLinks: number;
  loginFormVisible: boolean;
  markers?: readonly ClientAreaMarker[]; // default []
};
export type SessionNotLoggedReason =
  | "fuera-del-banco"
  | "otra-ruta"
  | "formulario-de-login"
  | "sin-productos";
export type SessionPageVerdict =
  | { kind: "logged_in" }
  | { kind: "client_area" } // área de clientes sin productos todavía, pero con marcadores de sesión (#139)
  | { kind: "not_logged_in"; reason: SessionNotLoggedReason };

/** Marcadores de sesión iniciada presentes en el texto visible (en el orden de declaración). */
export function clientAreaMarkers(text: string): ClientAreaMarker[] {
  const t = normalizeDescription(text);
  return (Object.keys(FALABELLA.session.clientAreaMarkers) as ClientAreaMarker[]).filter((k) =>
    FALABELLA.session.clientAreaMarkers[k].test(t),
  );
}

/** «Última conexión en la web» solo aparece con sesión iniciada; se exige además otro marcador. */
export function hasClientAreaSignals(m: readonly ClientAreaMarker[]): boolean {
  return m.includes("ultima-conexion") && new Set(m).size >= 2;
}

export function isPublicHomeUrl(url: string): boolean {
  if (!isBankUrl(url)) return false;
  try {
    return new URL(url).pathname === "/";
  } catch {
    return false;
  }
}

/**
 * `logged_in`: ruta del área de clientes + sin formulario de login + al menos 1 producto.
 * `client_area`: lo mismo pero con 0 productos y marcadores de sesión suficientes (la lista aún no renderiza).
 */
export function classifySessionPage(s: SessionPageSignals): SessionPageVerdict {
  if (!isBankUrl(s.url)) return { kind: "not_logged_in", reason: "fuera-del-banco" };
  let pathname = "";
  try {
    pathname = new URL(s.url).pathname;
  } catch {
    return { kind: "not_logged_in", reason: "fuera-del-banco" };
  }
  if (!pathname.startsWith(FALABELLA.urls.loggedInPath))
    return { kind: "not_logged_in", reason: "otra-ruta" };
  if (s.loginFormVisible) return { kind: "not_logged_in", reason: "formulario-de-login" };
  if (s.productLinks < 1)
    return hasClientAreaSignals(s.markers ?? [])
      ? { kind: "client_area" }
      : { kind: "not_logged_in", reason: "sin-productos" };
  return { kind: "logged_in" };
}

const REASON_TEXT: Record<SessionNotLoggedReason, string> = {
  "fuera-del-banco": "fuera del sitio del banco",
  "otra-ruta": "fuera del área de clientes",
  "formulario-de-login": "con el formulario de login visible",
  "sin-productos": "sin productos visibles",
};

export function sessionReasonText(r: SessionNotLoggedReason): string {
  return REASON_TEXT[r];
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

/**
 * `enterFromHome` (opcional) se llama a lo más una vez por verificación, solo si la página quedó en la home
 * pública; nunca hace `goto` ni tipea nada.
 */
export async function checkStoredSession(
  page: SessionCheckPage,
  opts: {
    url: string;
    navTimeoutMs: number;
    waitLoggedIn: () => Promise<boolean>;
    pause: () => Promise<void>;
    log: { warn(m: string): void };
    retries?: number;
    enterFromHome?: () => Promise<boolean>;
  },
): Promise<SessionCheckResult> {
  const retries = opts.retries ?? 1;
  let homeTried = false;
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
      if (opts.enterFromHome && !homeTried && isPublicHomeUrl(page.url())) {
        homeTried = true;
        const ok = await opts.enterFromHome().catch(() => false);
        if (ok) return { kind: "logged_in" };
      }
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
