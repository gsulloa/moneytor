// Santander España con --connect: el Chrome del usuario ya tiene (o no) la sesión; aquí solo se verifica.
import type { Page } from "playwright";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { SAN_ACCOUNTS_URL, SAN_HOST, SAN_LOGGED_IN_PATHS, SAN_MSG, SAN_TIMEOUTS } from "./config.ts";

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

/**
 * Navega a «Cuentas» y comprueba que no redirige al login. Esa navegación es también la primera carga
 * de datos: el listener de respuestas debe estar registrado antes. Nunca se loguea la URL.
 */
export async function verifySantanderSession(
  ctx: ProviderContext,
  page?: SanSessionPage,
): Promise<void> {
  const p = page ?? (await ctx.browser()).page;
  await p
    .goto(SAN_ACCOUNTS_URL, { waitUntil: "domcontentloaded", timeout: SAN_TIMEOUTS.nav })
    .catch(() => null);
  await p
    .waitForURL(
      (u) => {
        const c = classifySantanderUrl(u.toString());
        return c !== "other" && c !== "login";
      },
      { timeout: SAN_TIMEOUTS.urlCheck },
    )
    .catch(() => null);
  if (classifySantanderUrl(p.url()) !== "logged_in") {
    throw new BankSyncError("auth", SAN_MSG.login);
  }
  ctx.log.info("Santander: sesión abierta en tu Chrome.");
}
