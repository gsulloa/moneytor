// Santander España (--connect o --launch-chrome): el usuario inicia sesión a mano; aquí solo se verifica
// y se navega a «Cuentas» por el menú lateral. Nunca se escriben credenciales.
import type { Page } from "playwright";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import {
  SAN_ACCOUNTS_PATH,
  SAN_GLOBAL_POSITION_PATH,
  SAN_HOME_URL,
  SAN_HOST,
  SAN_LOGGED_IN_PATHS,
  SAN_MENU_ACCOUNTS_BUTTON,
  SAN_MENU_ACCOUNTS_ITEM,
  SAN_MSG,
  SAN_TIMEOUTS,
} from "./config.ts";

export function classifySantanderUrl(url: string): "logged_in" | "login" | "other" {
  try {
    const u = new URL(url);
    if (u.hostname !== SAN_HOST) return "other";
    if (SAN_LOGGED_IN_PATHS.some((p) => u.pathname.startsWith(p))) return "logged_in";
    if (u.pathname.startsWith("/oneweb")) return "login";
  } catch {
    // URL inválida
  }
  return "other";
}

export type SanSessionPage = Pick<Page, "goto" | "waitForURL" | "url">;
export type SanNavPage = Pick<Page, "waitForURL" | "getByRole">;

function pathIs(url: URL, path: string): boolean {
  return url.hostname === SAN_HOST && url.pathname.replace(/\/$/, "") === path;
}

export function isGlobalPosition(url: string): boolean {
  try {
    return pathIs(new URL(url), SAN_GLOBAL_POSITION_PATH);
  } catch {
    return false;
  }
}

/**
 * Abre el inicio y comprueba que hay sesión (posición global). Con --launch-chrome, si no la hay espera
 * al usuario en esa ventana. Nunca se loguea la URL.
 */
export async function verifySantanderSession(
  ctx: ProviderContext,
  page?: SanSessionPage,
): Promise<void> {
  const p = page ?? (await ctx.browser()).page;
  const opened = () =>
    ctx.log.info(
      ctx.launchedChrome === true
        ? "Santander: sesión abierta en el Chrome que abrió el script."
        : "Santander: sesión abierta en tu Chrome.",
    );
  await p
    .goto(SAN_HOME_URL, { waitUntil: "domcontentloaded", timeout: SAN_TIMEOUTS.nav })
    .catch(() => null);
  await p
    .waitForURL((u) => pathIs(u, SAN_GLOBAL_POSITION_PATH), { timeout: SAN_TIMEOUTS.urlCheck })
    .catch(() => null);
  if (isGlobalPosition(p.url())) {
    opened();
    return;
  }
  if (ctx.launchedChrome === true) {
    await ctx.waitForHuman({
      message: SAN_MSG.loginLaunch,
      done: async () => isGlobalPosition(p.url()),
      timeoutMs: SAN_TIMEOUTS.login,
      kind: "manual",
    });
    opened();
    return;
  }
  throw new BankSyncError("auth", SAN_MSG.login);
}

/**
 * Llega a «Cuentas» por el menú lateral (la URL directa redirige sin cargar datos). Esa navegación es la
 * primera carga de datos: el listener de respuestas debe estar registrado antes.
 */
export async function navigateToAccounts(page: SanNavPage, pause: () => Promise<void>): Promise<void> {
  const item = page.getByRole("menuitem", { name: SAN_MENU_ACCOUNTS_ITEM, exact: true });
  if (!(await item.isVisible().catch(() => false))) {
    await page
      .getByRole("button", { name: SAN_MENU_ACCOUNTS_BUTTON, exact: true })
      .click({ timeout: SAN_TIMEOUTS.urlCheck });
    await pause();
  }
  await item.click({ timeout: SAN_TIMEOUTS.urlCheck });
  await page.waitForURL((u) => pathIs(u, SAN_ACCOUNTS_PATH), { timeout: SAN_TIMEOUTS.nav });
}
