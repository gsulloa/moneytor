// Capa Playwright de Banco Falabella. Lee el DOM renderizado (las APIs del sitio vienen cifradas):
// las URLs de las peticiones solo se usan para ESPERAR, nunca para leer su cuerpo.
// Solo importa tipos de Playwright: el navegador se carga en `core/browser.ts`.
import type { Frame, Page, Response } from "playwright";
import { z } from "zod";
import { describeAge, safeUrlPath } from "../../core/diagnostics.ts";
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
  CMR_DIAG,
  CMR_HTML,
  CMR_SELECTS,
  CMR_STATE,
  CMR_TABLES,
  CMR_VIEW,
  OVERLAY_SUMMARY,
  PAGE_SUMMARY,
  PRODUCT_LINK_TEXTS,
} from "./dom-scripts.ts";
import {
  assertSafeToClick,
  classifyCmrLoad,
  classifyHomePage,
  classifyLoginText,
  cmrEmptyMessageSeen,
  cmrPageFingerprint,
  cmrLoadStep,
  parseCmrInvoicedSummary,
  parseProductLinks,
  productFromText,
} from "./parse.ts";
import type {
  CcRowRaw,
  CmrLoadState,
  CmrTableRaw,
  HomeVerdict, PageSummary,
  SelectOption,
} from "./parse.ts";
import {
  cmrDiagText,
  cmrEmptyStatementVerdict,
  cmrPagerReasonText,
  cmrPostedRowCount,
  cmrPagerMissingForFullPage,
  cmrStatementReady,
  cmrStatementTimeoutAccept,
  isOnFirstCmrPage,
  isRecoverableCmrFailure,
  readAllCmrPages,
  waitForStableCmrView,
} from "./cmr-pager.ts";
import type { CmrDiagRead, CmrPageView, CmrPager, CmrPagerFailed } from "./cmr-pager.ts";
import { billingOptionsMessages, pickBillingSelect, waitForBillingOptions } from "./cmr-billing.ts";
import type { BillingOptionsResult } from "./cmr-billing.ts";
import { createOverlayPage, dismissOverlaysWith, overlayDiagnostic } from "./overlay.ts";
import {
  checkStoredSession,
  classifySessionPage,
  clientAreaMarkers,
  sessionNetworkError,
  sessionReasonText,
} from "./session-check.ts";
import type { ClientAreaMarker, SessionPageSignals, SessionPageVerdict } from "./session-check.ts";
import { FALABELLA } from "./selectors.ts";

/** Páginas de un estado de cuenta, en orden; `pagerFound: false` sin paginador (#137). `emptyReason` solo si se
 *  leyeron 0 filas Y hay evidencia de estado vacío (#141). */
export type CmrStatementPages = { pages: CmrTableRaw[][]; pagerFound: boolean; emptyReason?: string | null };

export interface FalabellaSite {
  login(input: { rut: string; password: string }): Promise<void>;
  /** En el home; expande "Mostrar otros productos" si existe. */
  productLinkTexts(): Promise<string[]>;
  /** Texto visible del home (solo lectura, sin navegar). */
  homeText?(): Promise<string>;
  openCc(ref: string): Promise<SelectOption[]>;
  ccRows(option: SelectOption): Promise<CcRowRaw[]>;
  openCmr(ref: string): Promise<CmrTableRaw[]>;
  cmrBillingOptions(): Promise<string[]>;
  /** Todas las páginas del estado de cuenta `billing`, en orden (#137). */
  cmrBillingPages(billing: string): Promise<CmrStatementPages>;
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
  .array(
    z.object({
      index: z.number(),
      options: z.array(z.string()),
      selected: z.string(),
      dateControl: z.boolean(),
    }),
  )
  .nullable();
const cmrStateSchema = z.object({
  host: z.boolean(),
  shadow: z.boolean(),
  lastLabel: z.boolean(),
  invoicedLabel: z.boolean(),
  tables: z.number(),
  text: z.string(),
});
const cmrPagerSchema = z
  .object({
    found: z.boolean(),
    count: z.number(),
    page: z.string(),
    nextEnabled: z.boolean(),
    prevEnabled: z.boolean(),
  })
  .nullable();
const cmrViewSchema = z
  .object({ pager: cmrPagerSchema, tables: cmrTablesSchema, invoicedText: z.string().nullable() })
  .nullable();
const cmrDiagSchema = z
  .object({
    sectionFound: z.boolean(),
    pagerText: z.string(),
    pagerHtml: z.string(),
    modalText: z.string(),
    tablesText: z.string(),
    sectionText: z.string(),
    html: z.string(),
  })
  .nullable();
const stringsSchema = z.array(z.string());
const pageSummarySchema = z.object({
  title: z.string(),
  headings: z.array(z.string()),
  text: z.string(),
});

const diagSuffix = (p: string | null): string => (p ? ` Diagnóstico guardado en ${p}.` : "");

export function antibotError(headful: boolean, diagnosticPath: string | null = null): BankSyncError {
  return new BankSyncError(
    "antibot",
    (headful
      ? "Banco Falabella bloqueó el acceso automatizado (página de error 403) incluso con ventana. Reintenta más tarde."
      : "Banco Falabella bloqueó el navegador sin ventana; corre con --headful (la agenda ya lo usa por defecto).") +
      diagSuffix(diagnosticPath),
  );
}

export function homeErrorFor(
  verdict: Exclude<HomeVerdict, "ok">,
  o: { status: number | null; headful: boolean; diagnosticPath: string | null },
): BankSyncError {
  const diag = diagSuffix(o.diagnosticPath);
  if (verdict === "antibot") {
    if (o.status === 403) return antibotError(o.headful, o.diagnosticPath);
    return new BankSyncError(
      "antibot",
      `Banco Falabella mostró una página de bloqueo o de error del sitio${o.status === 429 ? " (HTTP 429)" : ""} (posible anti-bot) en vez del home. No se envió tu clave; se reintentará en la próxima corrida.${diag}`,
    );
  }
  if (verdict === "maintenance") {
    if (o.status !== null && o.status >= 500) {
      return new BankSyncError(
        "maintenance",
        `Banco Falabella respondió HTTP ${o.status} (sitio caído o en mantención). No se envió tu clave. Intenta más tarde.${diag}`,
      );
    }
    return new BankSyncError(
      "maintenance",
      `Banco Falabella está en mantención (aviso en la página principal). No se envió tu clave. Intenta más tarde.${diag}`,
    );
  }
  return new BankSyncError(
    "antibot",
    `Banco Falabella entregó una página incompleta, sin el botón «Mi Cuenta» y sin aviso de mantención (página degradada o posible bloqueo temporal). No se envió tu clave; se reintentará en la próxima corrida.${diag}`,
  );
}

/** Espera de verdad a que el locator sea visible. el timeout de `isVisible` se ignora en Playwright. */
export async function visibleWithin(
  loc: { waitFor(o: { state: "visible"; timeout: number }): Promise<unknown> },
  timeoutMs: number,
): Promise<boolean> {
  try {
    await loc.waitFor({ state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

const BLOCK_TEXTS = /¡Oops, tuvimos un problema|No pudimos conectarnos/i;

export function loginFormMissingError(
  blockTextSeen: boolean,
  diagnosticPath: string | null = null,
): BankSyncError {
  return new BankSyncError(
    "antibot",
    "Banco Falabella entregó una página sin el formulario de login (posible bloqueo temporal)." +
      (blockTextSeen ? " La página muestra un mensaje de error del sitio." : "") +
      " No se envió tu clave; se reintentará en la próxima corrida." +
      diagSuffix(diagnosticPath),
  );
}

/**
 * Ejecuta un paso ANTERIOR al envío de la clave. Un TimeoutError de Playwright (campo/botón del
 * login que no aparece) se clasifica como antibot. Nunca se usa para pasos posteriores al envío.
 */
export async function guardPreSubmit<T>(
  step: () => Promise<T>,
  bodyText: () => Promise<string>,
  onFail?: (text: string) => Promise<string | null>,
): Promise<T> {
  try {
    return await step();
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") {
      const text = await bodyText().catch(() => "");
      const path = onFail ? await onFail(text).catch(() => null) : null;
      throw loginFormMissingError(BLOCK_TEXTS.test(text), path);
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

/**
 * Adaptador de Playwright del paginador de la CMR (#137, #141). Solo clics de UI sobre los botones y lectura del DOM
 * renderizado; no se leen respuestas de red, cookies ni storage.
 */
export function createPlaywrightCmrPager(
  page: Page,
  deps: { beforeClick: () => Promise<void>; changeTimeoutMs: number; stableMs: number; everyMs: number },
): CmrPager {
  const read = async (): Promise<CmrPageView | null> => {
    try {
      const v = await evalJson(page, CMR_VIEW, cmrViewSchema, "vista de la CMR");
      if (v === null || v.pager === null) return null;
      return {
        state: v.pager,
        tables: v.tables ?? [],
        summary: v.invoicedText ? parseCmrInvoicedSummary(v.invoicedText) : null,
      };
    } catch {
      return null; // la página puede estar re-renderizando
    }
  };
  // Los CSS de Playwright atraviesan shadow roots abiertos.
  const pagerButton = (imgCss: string) =>
    page
      .locator(`${FALABELLA.cmr.hostTag} ${FALABELLA.cmr.pagerButtonCss}`)
      .filter({ has: page.locator(imgCss) })
      .filter({ visible: true });
  const click = async (imgCss: string, what: string): Promise<void> => {
    await deps.beforeClick();
    const b = pagerButton(imgCss);
    if ((await b.count()) !== 1) {
      throw new BankSyncError(
        "provider",
        `Banco Falabella: no se encontró un único botón «${what}» de la CMR. Corre con --headful --capture.`,
      );
    }
    // Sin force: si el botón está deshabilitado el clic debe fallar.
    await b.click({ timeout: FALABELLA.timeouts.element });
  };
  return {
    read,
    clickNext: () => click(FALABELLA.cmr.pagerNextImgCss, "avanzar"),
    waitFor: (accept, timeoutMs) =>
      waitForStableCmrView({
        read,
        accept,
        stableMs: deps.stableMs,
        timeoutMs: timeoutMs ?? deps.changeTimeoutMs,
        everyMs: deps.everyMs,
        sleep: (ms) => page.waitForTimeout(ms),
        now: () => Date.now(),
      }),
  };
}

/** Solo estado y ruta de las respuestas /movement-cc/ (nunca cuerpo ni headers; regla Bancos). */
function recordCmrResponses(page: Page): { lines: () => string[]; stop: () => void } {
  const t0 = Date.now();
  const out: string[] = [];
  const fn = (r: Response): void => {
    if (!FALABELLA.responses.cmrAny.test(r.url())) return;
    out.push(`+${((Date.now() - t0) / 1000).toFixed(1)} s ${r.status()} ${safeUrlPath(r.url())}`);
    if (out.length > 30) out.shift();
  };
  page.on("response", fn);
  return { lines: () => [...out], stop: () => void page.off("response", fn) };
}

type StatementFailure = CmrPagerFailed & { phase: "select" | "statement" | "read" };
type StatementOk = {
  ok: true;
  pages: CmrTableRaw[][];
  pagerFound: boolean;
  retriedClicks: number;
  first: CmrPageView;
};

export function createPlaywrightSite(ctx: ProviderContext): FalabellaSite {
  const T = FALABELLA.timeouts;
  let ccFrame: Frame | null = null;
  let billingSelectIndex = -1;
  let cmrRef: string | null = null;

  const getPage = async (): Promise<Page> => (await ctx.browser()).page;

  // El aviso de "el popup sigue ahí" se muestra una sola vez por corrida.
  let overlayWarned = false;
  let overlayDiagSaved = false;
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

  async function dismissOverlays(opts: { anyVisible?: boolean } = {}): Promise<void> {
    const page = await getPage();
    const result = await dismissOverlaysWith(
      createOverlayPage(page, { mode: opts.anyVisible ? "any-visible" : "blocking" }),
      { log: overlayLog },
    );
    if (result.status !== "still_visible" || overlayDiagSaved) return;
    overlayDiagSaved = true;
    const raw: unknown = await page.evaluate(OVERLAY_SUMMARY).catch(() => null);
    const { text, meta } = overlayDiagnostic(raw, result.steps);
    await saveDiagnostic({ name: "aviso-emergente-persistente", page, text, screenshot: false, meta });
    // screenshot: false → página con sesión iniciada (saldos, nombre); no se puede sanitizar una captura.
  }

  // Último veredicto de isLoggedIn(), para explicar por qué una sesión guardada no sirvió (#117).
  type SeenSession = {
    verdict: SessionPageVerdict;
    productLinks: number;
    loginFormVisible: boolean;
    markers: readonly ClientAreaMarker[];
  };
  let lastSession: SeenSession | null = null;
  // Cómo se reconoció la sesión en esta corrida (#139).
  let sessionByClientArea = false;
  let enteredViaMiCuenta = false;

  async function loginFormIsVisible(page: Page): Promise<boolean> {
    return (
      (await page
        .locator(FALABELLA.login.rutCss)
        .first()
        .isVisible()
        .catch(() => false)) ||
      (await page
        .getByRole("textbox", { name: FALABELLA.login.rutTextbox.name })
        .first()
        .isVisible()
        .catch(() => false))
    );
  }

  async function readSessionSignals(page: Page): Promise<Required<SessionPageSignals>> {
    const url = page.url();
    const loginFormVisible = await loginFormIsVisible(page);
    let productLinks = 0;
    let markers: ClientAreaMarker[] = [];
    if (url.includes(FALABELLA.urls.loggedInPath)) {
      try {
        const texts = await evalJson(page, PRODUCT_LINK_TEXTS, stringsSchema, "links de producto");
        productLinks = parseProductLinks(texts).length;
      } catch {
        productLinks = 0;
      }
      if (productLinks === 0) markers = clientAreaMarkers(await bodyText(page));
    }
    return { url, productLinks, loginFormVisible, markers };
  }

  async function isLoggedIn(): Promise<boolean> {
    try {
      const page = await getPage();
      const signals = await readSessionSignals(page);
      const verdict = classifySessionPage(signals);
      lastSession = {
        verdict,
        productLinks: signals.productLinks,
        loginFormVisible: signals.loginFormVisible,
        markers: signals.markers,
      };
      return verdict.kind === "logged_in";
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

  async function pageSummary(page: Page): Promise<PageSummary> {
    try {
      const parsed = pageSummarySchema.safeParse(await page.evaluate(PAGE_SUMMARY));
      if (parsed.success) return parsed.data;
    } catch {
      // se cae al texto plano
    }
    return { title: "", headings: [], text: await bodyText(page) };
  }

  async function saveDiagnostic(input: {
    name: string;
    page: Page;
    text: string;
    screenshot: boolean;
    html?: string;
    meta: Record<string, string | number | boolean | null | readonly string[]>;
  }): Promise<string | null> {
    if (!ctx.diagnostics) return null;
    const shot = input.screenshot
      ? await input.page.screenshot({ type: "png", fullPage: false, timeout: 5_000 }).catch(() => null)
      : null;
    return ctx.diagnostics.save({
      name: input.name,
      text: input.text,
      html: input.html,
      screenshot: shot,
      meta: {
        ...input.meta,
        path: safeUrlPath(input.page.url()),
        headful: ctx.headful,
        connected: ctx.connected,
        reusedStoredLogin: ctx.restoredSession === true,
        storedLoginAge: ctx.restoredSessionSavedAt
          ? describeAge(Date.now() - ctx.restoredSessionSavedAt.getTime())
          : null,
      },
    });
  }

  async function readCmrState(page: Page): Promise<CmrLoadState | null> {
    try {
      return await evalJson(page, CMR_STATE, cmrStateSchema, "estado de la CMR");
    } catch {
      return null;
    }
  }

  async function selectedBilling(page: Page): Promise<string | null> {
    try {
      const selects = await evalJson(page, CMR_SELECTS, cmrSelectsSchema, "selects de la CMR");
      return selects?.find((x) => x.index === billingSelectIndex)?.selected ?? null;
    } catch {
      return null;
    }
  }

  async function failStatement(
    f: StatementFailure,
    billing: string,
    attempts: number,
    responses: string[],
  ): Promise<never> {
    const page = await getPage();
    const diag: CmrDiagRead | null = await evalJson(page, CMR_DIAG, cmrDiagSchema, "diagnóstico de la CMR").catch(
      () => null,
    );
    const obs = f.observed;
    const diagPath = await saveDiagnostic({
      name: f.reason === "statement_not_loaded" ? "cmr-estado-sin-cargar" : "cmr-paginacion",
      page,
      text: cmrDiagText(diag, responses),
      html: diag?.html ?? "",
      screenshot: false,
      meta: {
        reason: f.reason,
        phase: f.phase,
        billing,
        attempts,
        pagesRead: f.pagesRead,
        lastPage: f.lastPage,
        found: f.state?.found ?? false,
        pagerCount: f.state?.count ?? 0,
        nextEnabled: f.state?.nextEnabled ?? false,
        prevEnabled: f.state?.prevEnabled ?? false,
        retriedClick: f.retriedClick,
        observedPage: obs?.state.page ?? null,
        observedFound: obs?.state.found ?? false,
        observedNextEnabled: obs?.state.nextEnabled ?? false,
        observedPrevEnabled: obs?.state.prevEnabled ?? false,
        observedRows: obs ? cmrPostedRowCount(obs.tables) : null,
        summaryBillingDate: obs?.summary?.billingDate ?? null,
        summaryBilledMinor: obs?.summary?.billedMinor ?? null,
        emptyMessage: obs?.summary?.emptyMessage ?? false,
        selectedBilling: await selectedBilling(page),
        sectionFound: diag?.sectionFound ?? false,
        modalText: (diag?.modalText ?? "").slice(0, 300),
        maxPages: FALABELLA.cmr.maxPages,
        responses,
      },
    });
    let detalle = "";
    if (f.reason === "statement_not_loaded" && obs && isOnFirstCmrPage(obs) && cmrPostedRowCount(obs.tables) === 0) {
      detalle = `; 0 filas y ${cmrEmptyStatementVerdict({ postedRows: 0, billing, summary: obs.summary }).why}`;
    } else if (f.reason === "statement_not_loaded" && obs && cmrPagerMissingForFullPage(obs)) {
      detalle = `; ${cmrPostedRowCount(obs.tables)} filas pero sin paginador, podrían faltar páginas`;
    }
    throw new BankSyncError(
      "provider",
      `Banco Falabella: no se pudo leer el estado de cuenta ${billing} de la CMR (${cmrPagerReasonText(f.reason, FALABELLA.cmr.maxPages)}${detalle}; páginas leídas: ${f.pagesRead}; intentos: ${attempts}). No se importa nada de Falabella en esta corrida para no dejar el estado de cuenta a medias. Corre con --headful --capture.${diagSuffix(diagPath)}`,
    );
  }

  async function openInvoicedTab(): Promise<BillingOptionsResult> {
    const page = await getPage();
    await ctx.humanPause();
    await dismissOverlays();
    await page.locator(FALABELLA.cmr.invoicedLabelCss).click({ timeout: T.element });
    return waitForBillingOptions({
      read: async () =>
        pickBillingSelect((await evalJson(page, CMR_SELECTS, cmrSelectsSchema, "selects de la CMR")) ?? []),
      minOptions: 2,
      stableMs: T.cmrBillingStableMs,
      timeoutMs: T.cmrBillingSettle,
      everyMs: 500,
      sleep: (ms) => page.waitForTimeout(ms),
      now: () => Date.now(),
    });
  }

  async function reopenCmrInvoiced(): Promise<void> {
    if (cmrRef === null) {
      throw new BankSyncError(
        "provider",
        "Banco Falabella: no se abrió la CMR antes de leer sus estados de cuenta.",
      );
    }
    const page = await getPage();
    await clickProduct(cmrRef);
    await page.locator(FALABELLA.cmr.invoicedLabelCss).waitFor({ state: "visible", timeout: T.cmrTables });
    const r = await openInvoicedTab();
    if (r.select === null) {
      throw new BankSyncError(
        "provider",
        "Banco Falabella: al volver a abrir la CMR no aparecieron las fechas de facturación. Corre con --headful --capture.",
      );
    }
    billingSelectIndex = r.select.index;
  }

  async function readStatementOnce(pager: CmrPager, billing: string): Promise<StatementOk | StatementFailure> {
    const page = await getPage();
    const before = await pager.read();
    const selected = await selectedBilling(page);
    if (!isOnFirstCmrPage(before)) {
      return {
        ok: false,
        reason: "not_first_page",
        phase: "select",
        pagesRead: 0,
        lastPage: before?.state.page ?? "",
        state: before?.state ?? null,
        observed: before,
        retriedClick: false,
      };
    }
    let preFp: string | null = null;
    if (selected !== billing) {
      preFp = before ? cmrPageFingerprint(before.tables) : null;
      await ctx.humanPause();
      await dismissOverlays();
      await Promise.all([
        page
          .waitForResponse((r) => FALABELLA.responses.cmrMovements.test(r.url()), { timeout: T.element })
          .catch(() => null),
        page
          .locator(`${FALABELLA.cmr.hostTag} ${FALABELLA.cmr.selectCss}`)
          .nth(billingSelectIndex)
          .selectOption({ label: billing }),
      ]);
    }
    const w = await pager.waitFor((v) => cmrStatementReady(v, billing, preFp), T.cmrStatementLoad);
    const first = w.view ?? (cmrStatementTimeoutAccept(w.last, billing) ? w.last : null);
    if (first === null) {
      return {
        ok: false,
        reason: "statement_not_loaded",
        phase: "statement",
        pagesRead: 0,
        lastPage: w.last?.state.page ?? "",
        state: w.last?.state ?? null,
        observed: w.last,
        retriedClick: false,
      };
    }
    ctx.log.info(
      `Banco Falabella: estado de cuenta ${billing} de la CMR cargado (cabecera: fecha ${first.summary?.billingDate ?? "?"}, monto facturado ${first.summary?.billedMinor ?? "?"}).`,
    );
    if (cmrPostedRowCount(first.tables) === 0) {
      return { ok: true, pages: [first.tables], pagerFound: first.state.found, retriedClicks: 0, first };
    }
    const r = await readAllCmrPages(pager, first, { maxPages: FALABELLA.cmr.maxPages });
    if (!r.ok) return { ...r, phase: "read" };
    return { ...r, first };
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
          await dismissOverlays({ anyVisible: true });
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
  // Host web2 observado tras el login (#117); la reutilización de la sesión está por confirmar con el sitio real.
  // Con la agenda (09:30/21:00) la sesión tiene ~12 h y lo esperable es que el banco ya la haya caducado (#90).
  // Solo con --connect: si la verificación terminó en la home pública, un único clic en «Mi Cuenta» (sin
  // tipear nada ni navegar). Si aparece el formulario de login se corta y sigue el login normal (#139).
  async function enterFromHome(): Promise<boolean> {
    const page = await getPage();
    const drawer = page
      .getByRole("button", { name: FALABELLA.login.openDrawerButton.name })
      .or(page.getByRole("link", { name: FALABELLA.login.openDrawerButton.name }))
      .first();
    if (!(await visibleWithin(drawer, T.miCuentaEntry))) return false;
    if (await loginFormIsVisible(page)) return false;
    assertSafeToClick((await drawer.textContent()) ?? "Mi Cuenta");
    ctx.log.info(
      "Banco Falabella: la verificación de la sesión terminó en la home pública; se prueba entrar una vez por «Mi Cuenta» (no se ingresa la clave).",
    );
    await ctx.humanPause();
    try {
      await drawer.click({ timeout: T.optionalClick });
    } catch {
      return false;
    }
    enteredViaMiCuenta = true;
    const r = await poll(
      page,
      async () => {
        if (await isLoggedIn()) return "in" as const;
        return lastSession?.loginFormVisible ? ("form" as const) : null;
      },
      T.existingSession,
    );
    if (r === "in") return true;
    if (r === "form") return false;
    if (lastSession?.verdict.kind !== "client_area") return false;
    sessionByClientArea = true;
    return true;
  }

  async function reuseOpenSession(): Promise<boolean> {
    const page = await getPage();
    // Tope corto de navegación. Un error de red de Chrome (chromewebdata) reintenta solo la navegación
    // (1 vez) y termina en `network` sin gastar el login (#96).
    const check = await checkStoredSession(page, {
      url: FALABELLA.urls.loggedInUrl,
      navTimeoutMs: T.sessionCheckNavigation,
      waitLoggedIn: async () => {
        if ((await poll(page, async () => ((await isLoggedIn()) ? true : null), T.existingSession)) === true)
          return true;
        if (lastSession?.verdict.kind !== "client_area") return false;
        sessionByClientArea = true;
        return true;
      },
      enterFromHome: ctx.connected ? enterFromHome : undefined,
      pause: () => ctx.humanPause(T.sessionRetryMinMs, T.sessionRetryMaxMs),
      log: ctx.log,
    });
    if (check.kind === "network_error") throw sessionNetworkError(check.where, ctx.connected);
    if (check.kind === "logged_in") {
      const extra =
        (sessionByClientArea ? " (área de clientes reconocida; los productos aún no aparecen)" : "") +
        (enteredViaMiCuenta ? " (entrando por «Mi Cuenta»)" : "");
      ctx.log.info(
        ctx.connected
          ? `Banco Falabella: sesión ya abierta en tu Chrome${extra}; no se ingresa la clave.`
          : `Banco Falabella: sesión guardada vigente${extra}; no se ingresa la clave.`,
      );
      return true;
    }
    const where = check.where;
    const age = ctx.restoredSessionSavedAt
      ? describeAge(Date.now() - ctx.restoredSessionSavedAt.getTime())
      : null;
    const seen = lastSession as SeenSession | null;
    const reason = seen && seen.verdict.kind === "not_logged_in" ? seen.verdict.reason : null;
    const summary = await pageSummary(page);
    // Sin captura: la página podría tener la sesión iniciada.
    await saveDiagnostic({
      name: "sesion-no-reconocida",
      page,
      text: summary.text,
      screenshot: false,
      meta: {
        verdict: "session-not-recognized",
        reason: reason ?? "desconocido",
        productLinks: seen?.productLinks ?? 0,
        loginFormVisible: seen?.loginFormVisible ?? false,
        clientAreaMarkers: seen?.markers ?? [],
        viaMiCuenta: enteredViaMiCuenta,
        title: summary.title,
        headings: summary.headings,
        textLength: summary.text.length,
      },
    });
    const why = reason ? `, ${sessionReasonText(reason)}` : "";
    await resetBeforeLogin();
    ctx.log.info(
      ctx.connected
        ? `Banco Falabella: no hay sesión abierta en tu Chrome (la página quedó en ${where}${why}); se intentará ingresar con RUT y clave (máximo 1 intento).`
        : `Banco Falabella: la sesión guardada${age ? ` (guardada hace ${age})` : ""} no sirvió (la página quedó en ${where}${why}); se intentará ingresar con RUT y clave (máximo 1 intento).`,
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
    const loginEntryVisible =
      status === 403 || status === 429 ? false : await visibleWithin(drawer, T.loginEntry);
    if (!loginEntryVisible) {
      const summary = await pageSummary(page);
      const verdict = classifyHomePage({ ...summary, status, loginEntryVisible });
      if (verdict !== "ok") {
        const diagnosticPath = await saveDiagnostic({
          name: `home-${verdict}`,
          page,
          text: summary.text,
          screenshot: true, // antes de tipear nada: la página es pública
          meta: {
            verdict,
            httpStatus: status,
            loginEntryVisible,
            title: summary.title,
            headings: summary.headings,
            textLength: summary.text.length,
          },
        });
        throw homeErrorFor(verdict, { status, headful: ctx.headful, diagnosticPath });
      }
    }

    const cookies = page.getByRole("button", { name: FALABELLA.login.cookiesButton.name }).first();
    if (await visibleWithin(cookies, T.cookiesBanner)) {
      await cookies.click().catch(() => undefined);
    }

    const pre = <R>(step: () => Promise<R>): Promise<R> =>
      guardPreSubmit(
        step,
        () => bodyText(page),
        (text) =>
          saveDiagnostic({
            name: "pre-submit-sin-formulario",
            page,
            text,
            screenshot: false, // el RUT pudo estar tipeado
            meta: { verdict: "login-form-missing", textLength: text.length },
          }),
      );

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

    async homeText() {
      const page = await getPage();
      return bodyText(page);
    },

    async productLinkTexts() {
      const page = await getPage();
      if (!(await isLoggedIn())) {
        try {
          await goHome();
        } catch (e) {
          if (!sessionByClientArea) throw e;
          throw new BankSyncError(
            "provider",
            "Banco Falabella: la sesión abierta se reconoció por el área de clientes, pero los productos no aparecieron. No se ingresó la clave; vuelve a correr (o con --headful --capture).",
          );
        }
      }
      // El home carga los productos por partes: se espera red quieta (acotada) y se cierran avisos.
      await page.waitForLoadState("networkidle", { timeout: T.networkIdle }).catch(() => undefined);
      await dismissOverlays();
      const more = page
        .getByRole("button", { name: FALABELLA.home.moreProductsName })
        .or(page.getByRole("link", { name: FALABELLA.home.moreProductsName }))
        .first();
      if (await visibleWithin(more, T.moreProducts)) {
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
      cmrRef = ref;
      const page = await getPage();
      const cmrMeta = (state: CmrLoadState | null, attempt: number, verdict: string) => ({
        verdict,
        attempt,
        host: state?.host ?? false,
        shadow: state?.shadow ?? false,
        lastLabel: state?.lastLabel ?? false,
        invoicedLabel: state?.invoicedLabel ?? false,
        tables: state?.tables ?? 0,
        emptyMessage: cmrEmptyMessageSeen(state?.text ?? ""),
        textLength: (state?.text ?? "").length,
      });
      let failDiag: string | null = null;
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) await ctx.humanPause(T.sessionRetryMinMs, T.sessionRetryMaxMs);
        await clickProduct(ref);
        const tables = await poll(
          page,
          async () => {
            const t = await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR");
            return t && t.length > 0 ? t : null;
          },
          T.cmrTables,
        );
        const state = tables ? null : await readCmrState(page);
        const step = cmrLoadStep(tables ? "tables" : classifyCmrLoad(state), attempt);
        if (step === "use_tables") {
          await ctx.humanPause(300, 900);
          await dismissOverlays();
          await page.locator(FALABELLA.cmr.lastMovementsLabelCss).click({ timeout: T.element });
          await page.waitForTimeout(T.afterResponse);
          return (await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR")) ?? [];
        }
        if (step === "empty") {
          await saveDiagnostic({
            name: "cmr-sin-movimientos",
            page,
            text: state?.text ?? "",
            screenshot: false,
            meta: cmrMeta(state, attempt, "cmr-empty"),
          });
          await dismissOverlays();
          await page
            .locator(FALABELLA.cmr.lastMovementsLabelCss)
            .click({ timeout: T.optionalClick })
            .catch(() => undefined);
          await page.waitForTimeout(T.afterResponse);
          return (
            (await evalJson(page, CMR_TABLES, cmrTablesSchema, "tablas de la CMR").catch(() => null)) ?? []
          );
        }
        if (step === "retry_navigation") {
          failDiag = await saveDiagnostic({
            name: "cmr-fallo-de-carga",
            page,
            text: state?.shadow ? state.text : await bodyText(page),
            screenshot: false,
            meta: cmrMeta(state, attempt, "cmr-load-failed"),
          });
          ctx.log.warn(
            "Banco Falabella: la CMR no terminó de cargar; se reintenta la navegación una vez (no se vuelve a ingresar la clave).",
          );
          continue;
        }
        throw new BankSyncError(
          "provider",
          `Banco Falabella: la CMR no cargó sus movimientos ni tras reintentar la navegación una vez (no es un estado de cuenta vacío). Corre con --headful --capture.${diagSuffix(failDiag)}`,
        );
      }
    },

    async cmrBillingOptions() {
      const r = await openInvoicedTab();
      for (const m of billingOptionsMessages(r)) ctx.log[m.level](m.text);
      if (!r.select) {
        billingSelectIndex = -1;
        return [];
      }
      billingSelectIndex = r.select.index;
      return r.select.dates;
    },

    async cmrBillingPages(billing) {
      const page = await getPage();
      if (billingSelectIndex < 0) {
        throw new BankSyncError("provider", "No hay select de facturación en la CMR.");
      }
      const pager = createPlaywrightCmrPager(page, {
        beforeClick: async () => {
          await ctx.humanPause();
          await dismissOverlays();
        },
        changeTimeoutMs: T.cmrPageChange,
        stableMs: T.cmrPageStableMs,
        everyMs: T.cmrPollMs,
      });
      const responses = recordCmrResponses(page);
      try {
        // El sitio no vuelve solo a la página 1 al cambiar de fecha y «atrás» se trababa (#141).
        if ((await selectedBilling(page)) !== billing && !isOnFirstCmrPage(await pager.read())) {
          ctx.log.info(
            `Banco Falabella: se vuelve a abrir la CMR para leer ${billing} desde la página 1 (no se vuelve a ingresar la clave).`,
          );
          await reopenCmrInvoiced();
        }
        let failure: StatementFailure | null = null;
        let attempts = 0;
        for (let attempt = 1; attempt <= 2; attempt++) {
          attempts = attempt;
          if (attempt === 2 && failure) {
            ctx.log.warn(
              `Banco Falabella: ${cmrPagerReasonText(failure.reason, FALABELLA.cmr.maxPages)} en el estado de cuenta ${billing} de la CMR; se vuelve a abrir la CMR y se relee desde la página 1 (no se vuelve a ingresar la clave).`,
            );
            await reopenCmrInvoiced();
          }
          const r = await readStatementOnce(pager, billing);
          if (r.ok) {
            if (r.retriedClicks > 0) {
              ctx.log.info(
                `Banco Falabella: en ${billing} se repitió el clic en «avanzar» ${r.retriedClicks} vez/veces porque el primero no tuvo efecto.`,
              );
            }
            const rows = r.pages.reduce((n, p) => n + cmrPostedRowCount(p), 0);
            const v = cmrEmptyStatementVerdict({ postedRows: rows, billing, summary: r.first.summary });
            return {
              pages: r.pages,
              pagerFound: r.pagerFound,
              emptyReason: v.verdict === "empty_ok" ? v.why : null,
            };
          }
          failure = r;
          if (!isRecoverableCmrFailure(r.reason)) break;
        }
        return await failStatement(failure as StatementFailure, billing, attempts, responses.lines());
      } finally {
        responses.stop();
      }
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
