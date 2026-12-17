// Santander España (--connect o --launch-chrome): el usuario inicia sesión a mano; aquí solo se verifica,
// se cierra el modal de publicidad (solo con su «X») y se navega a «Cuentas» por la barra superior (con el
// menú lateral de respaldo). Nunca se escriben credenciales. La lógica es pura sobre el puerto `SanUi`.
import type { Page } from "playwright";
import { BankSyncError } from "../../core/errors.ts";
import type { Logger, ProviderContext } from "../../core/provider.ts";
import {
  SAN_GLOBAL_POSITION_PATH,
  SAN_HOME_URL,
  SAN_HOST,
  SAN_LOGGED_IN_PATHS,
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

export type SanTarget = "topTrigger" | "topOption" | "sideMenu" | "sideSection" | "sideItem";

/** Puerto de la UI de Santander (adaptador Playwright en `ui.ts`). */
export interface SanUi {
  url(): string;
  /** Nunca lanzan: devuelven false ante error/timeout. */
  click(target: SanTarget, timeoutMs: number): Promise<boolean>;
  isVisible(target: SanTarget): Promise<boolean>;
  waitForAccounts(timeoutMs: number): Promise<boolean>;
  promoVisible(): Promise<boolean>;
  waitPromoVisible(timeoutMs: number): Promise<boolean>;
  waitPromoHidden(timeoutMs: number): Promise<boolean>;
  /** Clica solo el botón de cerrar del diálogo de promo; false si no hay o su nombre es prohibido. */
  clickPromoClose(): Promise<boolean>;
  installPromoHandler(): Promise<void>;
  removePromoHandler(): Promise<void>;
  ariaSnapshot(): Promise<string>;
}

export class SanNavFailure extends Error {
  readonly trace: string[];
  constructor(trace: string[]) {
    super("santander-es: no se llegó a Cuentas");
    this.trace = trace;
  }
}

export type PromoResult = "none" | "closed" | "still_visible";

/**
 * Cierra el modal de publicidad con su «X» (un solo intento; nunca teclado ni aceptar la oferta). Nunca lanza.
 */
export async function dismissPromoWith(
  ui: SanUi,
  opts: { log: Logger; appearMs?: number; hideMs?: number },
): Promise<PromoResult> {
  let seen = false;
  try {
    if (!(await ui.waitPromoVisible(opts.appearMs ?? SAN_TIMEOUTS.promoAppear))) return "none";
    seen = true;
    const clicked = await ui.clickPromoClose();
    if (clicked && (await ui.waitPromoHidden(opts.hideMs ?? SAN_TIMEOUTS.promoHide))) {
      opts.log.info("Santander: se cerró un aviso publicitario.");
      return "closed";
    }
    opts.log.warn(SAN_MSG.promoStillVisible);
    return "still_visible";
  } catch {
    return seen ? "still_visible" : "none";
  }
}

/**
 * Llega a «Cuentas» (la URL directa redirige sin cargar datos): barra superior y, si falla, menú lateral.
 * Cada paso se intenta una sola vez. Esa navegación es la primera carga de datos: el listener de
 * respuestas debe estar registrado antes.
 */
export async function navigateToAccountsWith(
  ui: SanUi,
  pause: () => Promise<void>,
): Promise<{ route: "top" | "side"; trace: string[] }> {
  const T = SAN_TIMEOUTS;
  const trace: string[] = [];
  // Ruta 1: barra superior
  if (await ui.click("topTrigger", T.navStep)) {
    trace.push("top:topTrigger:ok");
    if (await ui.waitForAccounts(T.quickUrl)) {
      trace.push("top:url:ok");
      return { route: "top", trace };
    }
    await pause();
    if (await ui.click("topOption", T.navStep)) {
      trace.push("top:topOption:ok");
      if (await ui.waitForAccounts(T.accountsUrl)) {
        trace.push("top:url:ok");
        return { route: "top", trace };
      }
      trace.push("top:url:fail");
    } else {
      trace.push("top:topOption:fail");
    }
  } else {
    trace.push("top:topTrigger:fail");
  }
  // Ruta 2: menú lateral
  await pause();
  if (await ui.isVisible("sideItem")) {
    trace.push("side:sideMenu:skip", "side:sideSection:skip");
  } else {
    if (!(await ui.click("sideMenu", T.navStep))) {
      trace.push("side:sideMenu:fail");
      throw new SanNavFailure(trace);
    }
    trace.push("side:sideMenu:ok");
    await pause();
    if (await ui.isVisible("sideItem")) {
      trace.push("side:sideSection:skip");
    } else {
      if (!(await ui.click("sideSection", T.navStep))) {
        trace.push("side:sideSection:fail");
        throw new SanNavFailure(trace);
      }
      trace.push("side:sideSection:ok");
      await pause();
    }
  }
  if (!(await ui.click("sideItem", T.navStep))) {
    trace.push("side:sideItem:fail");
    throw new SanNavFailure(trace);
  }
  trace.push("side:sideItem:ok");
  if (await ui.waitForAccounts(T.accountsUrl)) {
    trace.push("side:url:ok");
    return { route: "side", trace };
  }
  trace.push("side:url:fail");
  throw new SanNavFailure(trace);
}
