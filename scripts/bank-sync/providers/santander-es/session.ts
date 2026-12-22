// Santander España (--connect o --launch-chrome): aquí se verifica la sesión,
// se cierra el modal de publicidad (solo con su «X»; si no puede, espera a que lo cierres) y se navega a
// «Cuentas» por la barra superior (con «Tus productos» de respaldo). El usuario inicia sesión a mano o, con
// --launch-chrome y credenciales configuradas, el script la inicia (login.ts) solo si la sesión expiró.
// La lógica es pura sobre el puerto `SanUi`.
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
  opts?: { login?: () => Promise<void> },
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
  if (ctx.launchedChrome === true && opts?.login) {
    await opts.login();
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

export type SanTarget = "topTrigger" | "topOption" | "topClose" | "productsGroup" | "productItem";

export type PromoCloseResult =
  | "clicked_role"
  | "clicked_name"
  | "clicked_attr"
  | "clicked_corner"
  | "no_overlay"
  | "no_candidate"
  | "click_failed";

export type SanSnapshots = {
  promoAria: string;
  promoHtml: string;
  navAria: string;
  promoClose: PromoCloseResult | null;
};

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
  /** Clica solo la «X» del aviso; nunca lanza. */
  clickPromoClose(): Promise<PromoCloseResult>;
  /** Guarda en memoria un volcado para el diagnóstico; nunca lanza. */
  snapshot(kind: "promo" | "nav"): Promise<void>;
  diagSnapshots(): SanSnapshots;
  installPromoHandler(): Promise<void>;
  removePromoHandler(): Promise<void>;
  ariaSnapshot(): Promise<string>;
  /** Espera ms (pausa entre reintentos). */
  wait(ms: number): Promise<void>;
}

export class SanNavFailure extends Error {
  readonly trace: string[];
  constructor(trace: string[]) {
    super("santander-es: no se llegó a Cuentas");
    this.trace = trace;
  }
}

export type PromoResult = "none" | "closed" | "closed_by_user" | "still_visible";

/**
 * Cierra el modal de publicidad con su «X» (un solo intento; nunca teclado ni aceptar la oferta). Si no
 * se cierra, espera a que el usuario lo cierre. Nunca lanza.
 */
export async function dismissPromoWith(
  ui: SanUi,
  opts: {
    log: Logger;
    appearMs?: number;
    hideMs?: number;
    /** Ventana de reintentos del cierre (por defecto SAN_TIMEOUTS.promoRetry); 0 = un solo intento. */
    retryMs?: number;
    humanMs?: number;
    waitHuman?: (message: string, done: () => Promise<boolean>, timeoutMs: number) => Promise<void>;
  },
): Promise<PromoResult> {
  let seen = false;
  try {
    if (!(await ui.waitPromoVisible(opts.appearMs ?? SAN_TIMEOUTS.promoAppear))) return "none";
    seen = true;
    // El aviso puede entrar con animación: se reintenta el cierre (rol → geometría) en una ventana acotada.
    await ui.snapshot("promo");
    const end = Date.now() + (opts.retryMs ?? SAN_TIMEOUTS.promoRetry);
    for (let first = true; ; first = false) {
      if (!first && !(await ui.promoVisible())) {
        opts.log.info("Santander: se cerró un aviso publicitario.");
        return "closed";
      }
      const r = await ui.clickPromoClose();
      if (r.startsWith("clicked_")) {
        if (await ui.waitPromoHidden(opts.hideMs ?? SAN_TIMEOUTS.promoHide)) {
          opts.log.info("Santander: se cerró un aviso publicitario.");
          return "closed";
        }
        break;
      }
      if (Date.now() >= end) break;
      await ui.wait(SAN_TIMEOUTS.promoPoll);
    }
    await ui.snapshot("promo"); // de nuevo, con el aviso ya asentado
    if (opts.waitHuman) {
      try {
        await opts.waitHuman(
          SAN_MSG.promoWaitHuman,
          async () => !(await ui.promoVisible()),
          opts.humanMs ?? SAN_TIMEOUTS.promoHuman,
        );
        opts.log.info("Santander: el aviso se cerró en la ventana.");
        return "closed_by_user";
      } catch {
        // venció la espera
      }
    }
    opts.log.warn(SAN_MSG.promoStillVisible);
    return "still_visible";
  } catch {
    return seen ? "still_visible" : "none";
  }
}

/**
 * Llega a «Cuentas» (la URL directa redirige sin cargar datos): barra superior y, si falla, «Tus
 * productos». Cada paso se intenta una sola vez. Esa navegación es la primera carga de datos: el listener
 * de respuestas debe estar registrado antes.
 */
export async function navigateToAccountsWith(
  ui: SanUi,
  pause: () => Promise<void>,
): Promise<{ route: "top" | "products"; trace: string[] }> {
  const T = SAN_TIMEOUTS;
  const trace: string[] = [];
  let triggered = false;
  // Ruta 1: barra superior
  if (await ui.click("topTrigger", T.navStep)) {
    triggered = true;
    trace.push("top:topTrigger:ok");
    if (await ui.waitForAccounts(T.quickUrl)) {
      trace.push("top:url:ok");
      return { route: "top", trace };
    }
    await ui.snapshot("nav");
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
  // Cerrar el desplegable si quedó abierto: si no, taparía «Tus productos»
  if (triggered) {
    if (await ui.isVisible("topClose")) {
      trace.push((await ui.click("topClose", T.navStep)) ? "top:topClose:ok" : "top:topClose:fail");
    } else {
      trace.push("top:topClose:skip");
    }
  }
  // Ruta 2: «Tus productos»
  await pause();
  if (await ui.isVisible("productItem")) {
    trace.push("products:productsGroup:skip");
  } else {
    if (!(await ui.click("productsGroup", T.navStep))) {
      trace.push("products:productsGroup:fail");
      throw new SanNavFailure(trace);
    }
    trace.push("products:productsGroup:ok");
    await pause();
  }
  if (!(await ui.click("productItem", T.navStep))) {
    trace.push("products:productItem:fail");
    throw new SanNavFailure(trace);
  }
  trace.push("products:productItem:ok");
  if (await ui.waitForAccounts(T.accountsUrl)) {
    trace.push("products:url:ok");
    return { route: "products", trace };
  }
  trace.push("products:url:fail");
  throw new SanNavFailure(trace);
}
