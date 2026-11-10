// Capa Playwright de Banco Falabella. Lee el DOM renderizado (las APIs del sitio vienen cifradas):
// las URLs de las peticiones solo se usan para ESPERAR, nunca para leer su cuerpo.
// Solo importa tipos de Playwright: el navegador se carga en `core/browser.ts`.
import type { Frame, Page } from "playwright";
import { z } from "zod";
import { BankSyncError } from "../../core/errors.ts";
import { gotoWithRetry } from "../../core/nav.ts";
import { readUntilStable } from "../../core/stable.ts";
import type { Logger, ProviderContext } from "../../core/provider.ts";
import {
  BODY_TEXT,
  CC_PERIOD_OPTIONS,
  CC_TABLE_HTML,
  CC_TABLE_ROWS,
  CLICK_INICIO,
  CMR_HTML,
  CMR_SELECTS,
  CMR_TABLES,
  PRODUCT_LINK_TEXTS,
} from "./dom-scripts.ts";
import {
  assertSafeToClick,
  classifyLoginText,
  isAntibotBlock,
  isMaintenanceText,
  parseDmy,
  parseProductLinks,
  productFromText,
} from "./parse.ts";
import type { CcRowRaw, CmrTableRaw, SelectOption } from "./parse.ts";
import { createOverlayPage, dismissOverlaysWith } from "./overlay.ts";
import { FALABELLA } from "./selectors.ts";

export interface FalabellaSite {
  login(input: { rut: string; password: string }): Promise<void>;
  /** En el home; expande "Mostrar otros productos" si existe. */
  productLinkTexts(): Promise<string[]>;
  openCc(ref: string): Promise<SelectOption[]>;
  ccRows(option: SelectOption): Promise<CcRowRaw[]>;
  openCmr(ref: string): Promise<CmrTableRaw[]>;
  cmrBillingOptions(): Promise<string[]>;
  cmrBillingTables(billing: string): Promise<CmrTableRaw[]>;
  /** Solo se llama con capture.enabled. */
  htmlSnapshot(kind: "cc" | "cmr"): Promise<string>;
}

const optionsSchema = z.array(z.object({ value: z.string(), text: z.string() })).nullable();
const ccRowsSchema = z
  .array(z.array(z.object({ text: z.string(), sortvalue: z.string().nullable() })))
  .nullable();
const cmrTablesSchema = z
  .array(z.object({ headers: z.array(z.string()), rows: z.array(z.array(z.string())) }))
  .nullable();
const cmrSelectsSchema = z
  .array(z.object({ index: z.number(), options: z.array(z.string()), selected: z.string() }))
  .nullable();
const stringsSchema = z.array(z.string());

export function antibotError(headful: boolean): BankSyncError {
  return new BankSyncError(
    "antibot",
    headful
      ? "Banco Falabella bloqueó el acceso automatizado (página de error 403) incluso con ventana. Reintenta más tarde."
      : "Banco Falabella bloqueó el navegador sin ventana; corre con --headful (la agenda ya lo usa por defecto).",
  );
}

const BLOCK_TEXTS = /¡Oops, tuvimos un problema|No pudimos conectarnos/i;

export function loginFormMissingError(blockTextSeen: boolean): BankSyncError {
  return new BankSyncError(
    "antibot",
    "Banco Falabella entregó una página sin el formulario de login (posible bloqueo temporal)." +
      (blockTextSeen ? " La página muestra un mensaje de error del sitio." : "") +
      " No se envió tu clave; se reintentará en la próxima corrida.",
  );
}

/**
 * Ejecuta un paso ANTERIOR al envío de la clave. Un TimeoutError de Playwright (campo/botón del
 * login que no aparece) se clasifica como antibot. Nunca se usa para pasos posteriores al envío.
 */
export async function guardPreSubmit<T>(
  step: () => Promise<T>,
  bodyText: () => Promise<string>,
): Promise<T> {
  try {
    return await step();
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") {
      const text = await bodyText().catch(() => "");
      throw loginFormMissingError(BLOCK_TEXTS.test(text));
    }
    throw e;
  }
}

function unexpected(what: string): BankSyncError {
  return new BankSyncError(
    "provider",
    `Respuesta inesperada de la página de Banco Falabella (${what}). Corre con --headful --capture.`,
  );
}

async function evalJson<T>(
  target: Page | Frame,
  script: string,
  schema: z.ZodType<T>,
  what: string,
): Promise<T> {
  const raw: unknown = await target.evaluate(script);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw unexpected(what);
  return parsed.data;
}

async function poll<T>(
  page: Page,
  fn: () => Promise<T | null>,
  timeoutMs: number,
  everyMs = 500,
): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await fn();
      if (v !== null) return v;
    } catch {
      // la página puede estar navegando; se reintenta hasta el timeout
    }
    if (Date.now() >= end) return null;
    await page.waitForTimeout(everyMs);
  }
}

async function findFrame(page: Page, css: string, timeoutMs: number): Promise<Frame | null> {
  return poll(
    page,
    async () => {
      const main = page.mainFrame();
      const frames = [main, ...page.frames().filter((f) => f !== main)];
      for (const f of frames) {
        if ((await f.locator(css).count()) > 0) return f;
      }
      return null;
    },
    timeoutMs,
  );
}

export function createPlaywrightSite(ctx: ProviderContext): FalabellaSite {
  const T = FALABELLA.timeouts;
  let ccFrame: Frame | null = null;
  let billingSelectIndex = -1;

  const getPage = async (): Promise<Page> => (await ctx.browser()).page;

  // El aviso de "el popup sigue ahí" se muestra una sola vez por corrida.
  let overlayWarned = false;
  const overlayLog: Logger = {
    info: (m) => ctx.log.info(m),
    error: (m) => ctx.log.error(m),
    debug: (m) => ctx.log.debug(m),
    warn: (m) => {
      if (overlayWarned) return ctx.log.debug(m);
      overlayWarned = true;
      ctx.log.warn(m);
    },
  };

  async function dismissOverlays(): Promise<void> {
    await dismissOverlaysWith(createOverlayPage(await getPage()), { log: overlayLog });
  }

  async function isLoggedIn(): Promise<boolean> {
    try {
      const page = await getPage();
      if (!page.url().includes(FALABELLA.urls.loggedInPath)) return false;
      const texts = await evalJson(page, PRODUCT_LINK_TEXTS, stringsSchema, "links de producto");
      return parseProductLinks(texts).length > 0;
    } catch {
      return false;
    }
  }

  async function bodyText(page: Page): Promise<string> {
    try {
      const t: unknown = await page.evaluate(BODY_TEXT);
      return typeof t === "string" ? t : "";
    } catch {
      return "";
    }
  }

  async function goHome(): Promise<void> {
    const page = await getPage();
    const clicked: unknown = await page.evaluate(CLICK_INICIO);
    if (clicked !== true) {
      throw new BankSyncError("provider", "No se encontró el link Inicio en Banco Falabella.");
    }
    const ok = await poll(
      page,
      async () => {
        const texts = await evalJson(page, PRODUCT_LINK_TEXTS, stringsSchema, "links de producto");
        return parseProductLinks(texts).length > 0 ? true : null;
      },
      T.element,
    );
    if (!ok) {
      throw new BankSyncError(
        "provider",
        "El home de Banco Falabella no mostró los productos. Corre con --headful --capture.",
      );
    }
    await dismissOverlays();
  }

  async function clickProduct(ref: string): Promise<void> {
    await goHome();
    const page = await getPage();
    const links = page.locator("a");
    const n = await links.count();
    for (let i = 0; i < n; i++) {
      const link = links.nth(i);
      const text = (await link.getAttribute("aria-label")) ?? (await link.textContent()) ?? "";
      if (productFromText(text)?.account.ref === ref) {
        assertSafeToClick(text);
        await ctx.humanPause();
        await dismissOverlays();
        try {
          await link.click({ timeout: T.element });
        } catch {
          // Un popup pudo aparecer entre medio: se cierra y se reintenta una sola vez.
          await dismissOverlays();
          await link.click({ timeout: T.element });
        }
        return;
      }
    }
    throw new BankSyncError(
      "provider",
      `No se encontró el producto ${ref} en el home de Banco Falabella.`,
    );
  }

  // Tras una sesión que no sirvió: cookies vencidas pueden redirigir y abortar el goto del home.
  // Se vacían las cookies del contexto propio (nunca las del Chrome del usuario con --connect) y se
  // corta cualquier navegación en curso antes del login normal.
  async function resetBeforeLogin(): Promise<void> {
    const { context, page } = await ctx.browser();
    if (!ctx.connected) await context.clearCookies().catch(() => undefined);
    await page.goto("about:blank").catch(() => undefined);
  }

  // Con --connect (Chrome del usuario) o con una sesión guardada restaurada: si ya hay sesión, no se ingresa la clave.
  // NO VERIFICADO con el sitio real en headless (BS-13): loggedInUrl y la persistencia de cookies están por confirmar.
  async function reuseOpenSession(): Promise<boolean> {
    const page = await getPage();
    // Un solo intento y con tope corto: si falla, se entra con clave (no vale la pena esperar 30 s).
    await page
      .goto(FALABELLA.urls.loggedInUrl, { waitUntil: "domcontentloaded", timeout: T.sessionCheckNavigation })
      .catch(() => null);
    const ok = await poll(page, async () => ((await isLoggedIn()) ? true : null), T.existingSession);
    if (ok) {
      ctx.log.info(
        ctx.connected
          ? "Banco Falabella: sesión ya abierta en tu Chrome; no se ingresa la clave."
          : "Banco Falabella: sesión guardada vigente; no se ingresa la clave.",
      );
      return true;
    }
    await resetBeforeLogin();
    ctx.log.info(
      ctx.connected
        ? "Banco Falabella: no hay sesión abierta en tu Chrome; se ingresa con RUT y clave (1 intento)."
        : "Banco Falabella: la sesión guardada no sirvió; se ingresa con RUT y clave (1 intento).",
    );
    return false;
  }

  async function loginInner(input: { rut: string; password: string }): Promise<void> {
    if ((ctx.connected || ctx.restoredSession === true) && (await reuseOpenSession())) return;
    const page = await getPage();
    const resp = await gotoWithRetry(page, FALABELLA.urls.home, {
      timeoutMs: T.navigation,
      pause: () => ctx.humanPause(2_000, 4_000),
      log: ctx.log,
      what: "Banco Falabella",
    });
    const drawer = page
      .getByRole("button", { name: FALABELLA.login.openDrawerButton.name })
      .or(page.getByRole("link", { name: FALABELLA.login.openDrawerButton.name }))
      .first();
    const status = resp?.status() ?? null;
    if (status === 403) throw antibotError(ctx.headful);
    const down = (resp?.status() ?? 0) >= 500;
    if (!down && isAntibotBlock({ status, text: await bodyText(page) })) {
      // El texto de error solo cuenta si el botón "Mi Cuenta" no aparece (evita falsos positivos).
      if (!(await drawer.isVisible({ timeout: 5_000 }).catch(() => false))) {
        throw antibotError(ctx.headful);
      }
    }
    if (down || isMaintenanceText(await bodyText(page))) {
      const visible = down ? false : await drawer.isVisible({ timeout: 10_000 }).catch(() => false);
      if (!visible) {
        throw new BankSyncError("maintenance", "Banco Falabella está en mantención. Intenta más tarde.");
      }
    }

    const cookies = page.getByRole("button", { name: FALABELLA.login.cookiesButton.name });
    if (await cookies.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await cookies.click().catch(() => undefined);
    }

    const pre = <R>(step: () => Promise<R>): Promise<R> =>
      guardPreSubmit(step, () => bodyText(page));

    await ctx.humanPause();
    await pre(() => drawer.click({ timeout: T.element }));

    await ctx.humanPause(300, 900);
    const rut = page
      .getByRole("textbox", { name: FALABELLA.login.rutTextbox.name })
      .or(page.locator(FALABELLA.login.rutCss))
      .first();
    await pre(() => rut.click({ timeout: T.element }));
    await pre(() => rut.pressSequentially(input.rut, { delay: 90, timeout: T.element }));

    await ctx.humanPause(300, 900);
    const pass = page
      .getByLabel(FALABELLA.login.passwordLabel, { exact: true })
      .or(page.getByRole("textbox", { name: FALABELLA.login.passwordLabel }))
      .first();
    await pre(() => pass.click({ timeout: T.element }));
    await pre(() => pass.pressSequentially(input.password, { delay: 90, timeout: T.element }));

    const submit = page.getByRole("button", { name: FALABELLA.login.submitButton.name });
    await pre(() => submit.waitFor({ state: "visible", timeout: T.element }));
    const enabled = await poll(
      page,
      async () => ((await submit.isEnabled()) ? true : null),
      10_000,
    );
    if (!enabled) {
      throw new BankSyncError(
        "provider",
        "El botón Ingresar no se habilitó: revisa el formato del RUT. No se envió el formulario.",
      );
    }
    await ctx.humanPause(300, 900);
    // Único clic en "Ingresar": nunca se reintenta.
    await submit.click();

    let outcome: "second_factor" | "captcha" | null = null;
    const end = Date.now() + T.loginOutcome;
    while (Date.now() < end) {
      if (await isLoggedIn()) return;
      if ((await page.locator(FALABELLA.login.captchaFrameCss).count().catch(() => 0)) > 0) {
        outcome = "captcha";
        break;
      }
      const code = classifyLoginText(await bodyText(page));
      if (code === "auth") {
        throw new BankSyncError(
          "auth",
          "Banco Falabella rechazó el RUT o la clave. No se reintenta para no bloquear tu clave: revisa los datos antes de volver a correr.",
        );
      }
      if (code === "blocked") {
        throw new BankSyncError(
          "blocked",
          "Banco Falabella indica que la clave está bloqueada. Desbloquéala en el sitio del banco.",
        );
      }
      if (code === "second_factor" || code === "captcha") {
        outcome = code;
        break;
      }
      await page.waitForTimeout(1_000);
    }

    if (outcome) {
      const label = outcome === "captcha" ? "captcha" : "segundo factor";
      if (!ctx.headful) {
        throw new BankSyncError(
          outcome,
          `Banco Falabella pidió ${label}. Vuelve a correr con --headful y complétalo en el navegador.`,
        );
      }
      await ctx.waitForHuman({
        message: `Completa el ${label} de Banco Falabella en el navegador`,
        done: isLoggedIn,
        timeoutMs: T.secondFactor,
        kind: outcome,
      });
      return;
    }

    if (ctx.capture.enabled) {
      await ctx.capture.save("login-sin-resultado", await bodyText(page), "text");
    }
    if (ctx.headful) {
      await ctx.waitForHuman({
        message:
          "No se pudo confirmar el ingreso. Si el banco pide un paso adicional, complétalo en el navegador",
        done: isLoggedIn,
        timeoutMs: T.manualFallback,
        kind: "manual",
      });
      return;
    }
    throw new BankSyncError(
      "provider",
      "No se pudo confirmar el ingreso a Banco Falabella. Vuelve a correr con --headful --capture .bank-sync/captures.",
    );
  }

  async function login(input: { rut: string; password: string }): Promise<void> {
    await loginInner(input);
    await dismissOverlays();
  }

  return {
    login,

    async productLinkTexts() {
      const page = await getPage();
      if (!(await isLoggedIn())) await goHome();
      // El home carga los productos por partes: se espera red quieta (acotada) y se cierran avisos.
      await page.waitForLoadState("networkidle", { timeout: T.networkIdle }).catch(() => undefined);
      await dismissOverlays();
      const more = page
        .getByRole("button", { name: FALABELLA.home.moreProductsName })
        .or(page.getByRole("link", { name: FALABELLA.home.moreProductsName }))
        .first();
      if (await more.isVisible({ timeout: 2_000 }).catch(() => false)) {
        const text = (await more.textContent()) ?? "Mostrar otros productos";
        assertSafeToClick(text);
        try {
          await more.click({ timeout: T.optionalClick });
          await ctx.humanPause();
        } catch {
          ctx.log.warn(
            "Banco Falabella: no se pudo abrir «Mostrar otros productos»; se sigue con los productos visibles. Si falta una cuenta o tarjeta, corre con --headful.",
          );
        }
      }
      const settled = await readUntilStable<string[]>({
        read: async () => {
          const texts = await evalJson(page, PRODUCT_LINK_TEXTS, stringsSchema, "links de producto");
          return parseProductLinks(texts).length > 0 ? texts : null;
        },
        key: (texts) =>
          parseProductLinks(texts)
            .map((l) => l.account.ref)
            .sort()
            .join("|"),
        stableMs: T.productsStableMs,
        timeoutMs: T.productsSettle,
        everyMs: 500,
        sleep: (ms) => page.waitForTimeout(ms),
        now: () => Date.now(),
      });
      if (!settled.stable) {
        ctx.log.warn(
          "Banco Falabella: la lista de productos no terminó de estabilizarse; se usa la última lectura.",
        );
      }
      // Si nunca hubo lectura válida, se devuelve la lectura cruda y el proveedor reporta el error.
      return (
        settled.value ??
        (await evalJson(page, PRODUCT_LINK_TEXTS, stringsSchema, "links de producto"))
      );
    },

    async openCc(ref) {
      await clickProduct(ref);
      const page = await getPage();
      const frame = await findFrame(page, FALABELLA.cc.periodSelectCss, T.element);
      if (!frame) {
        throw new BankSyncError(
          "provider",
          "La cuenta corriente no mostró el filtro de periodos. Corre con --headful --capture.",
        );
      }
      ccFrame = frame;
      const options = await evalJson(frame, CC_PERIOD_OPTIONS, optionsSchema, "periodos");
      return options ?? [];
    },

    async ccRows(option) {
      const page = await getPage();
      if (!ccFrame) throw new BankSyncError("provider", "La cuenta corriente no está abierta.");
      await ctx.humanPause();
      await dismissOverlays();
      await Promise.all([
        page
          .waitForResponse((r) => FALABELLA.responses.ccPeriod.test(r.url()), {
            timeout: T.element,
          })
          .catch(() => null),
        ccFrame.selectOption(FALABELLA.cc.periodSelectCss, { value: option.value }),
      ]);
      await page.waitForTimeout(T.afterResponse);
      const frame = (await findFrame(page, FALABELLA.cc.periodSelectCss, T.element)) ?? ccFrame;
      ccFrame = frame;
      const rows = await poll(
        page,
        async () => evalJson(frame, CC_TABLE_ROWS, ccRowsSchema, "tabla de movimientos"),
        5_000,
      );
      return rows ?? [];
    },

    async openCmr(ref) {
      await clickProduct(ref);
      const page = await getPage();
      const tables = await poll(
        page,
        async () => {
          const t = await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR");
          return t && t.length > 0 ? t : null;
        },
        T.cmrTables,
      );
      if (!tables) {
        throw new BankSyncError(
          "provider",
          "La CMR no mostró movimientos. Corre con --headful --capture.",
        );
      }
      await ctx.humanPause(300, 900);
      await dismissOverlays();
      await page.locator(FALABELLA.cmr.lastMovementsLabelCss).click({ timeout: T.element });
      await page.waitForTimeout(T.afterResponse);
      return (await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR")) ?? [];
    },

    async cmrBillingOptions() {
      const page = await getPage();
      await ctx.humanPause();
      await dismissOverlays();
      await page.locator(FALABELLA.cmr.invoicedLabelCss).click({ timeout: T.element });
      const found = await poll(
        page,
        async () => {
          const selects = await evalJson(page, CMR_SELECTS, cmrSelectsSchema, "selects de la CMR");
          const s = selects?.find((x) => x.options.some((o) => parseDmy(o) !== null));
          return s ?? null;
        },
        10_000,
      );
      if (!found) {
        ctx.log.warn("Banco Falabella no mostró fechas de facturación de la CMR.");
        billingSelectIndex = -1;
        return [];
      }
      billingSelectIndex = found.index;
      return found.options.filter((o) => parseDmy(o) !== null);
    },

    async cmrBillingTables(billing) {
      const page = await getPage();
      if (billingSelectIndex < 0) {
        throw new BankSyncError("provider", "No hay select de facturación en la CMR.");
      }
      const selects = await evalJson(page, CMR_SELECTS, cmrSelectsSchema, "selects de la CMR");
      const current = selects?.find((x) => x.index === billingSelectIndex)?.selected;
      if (current !== billing) {
        await ctx.humanPause();
        await dismissOverlays();
        await Promise.all([
          page
            .waitForResponse((r) => FALABELLA.responses.cmrMovements.test(r.url()), {
              timeout: T.element,
            })
            .catch(() => null),
          page
            .locator(`${FALABELLA.cmr.hostTag} ${FALABELLA.cmr.selectCss}`)
            .nth(billingSelectIndex)
            .selectOption({ label: billing }),
        ]);
      }
      await page.waitForTimeout(T.afterResponse);
      return (await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR")) ?? [];
    },

    async htmlSnapshot(kind) {
      const page = await getPage();
      let raw: unknown = "";
      if (kind === "cc") {
        if (ccFrame) raw = await ccFrame.evaluate(CC_TABLE_HTML);
      } else {
        raw = await page.evaluate(CMR_HTML);
      }
      return typeof raw === "string" ? raw : "";
    },
  };
}
