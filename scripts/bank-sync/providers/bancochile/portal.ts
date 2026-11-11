// Capa de navegación de Banco de Chile: login con Playwright y transporte fetch desde la página.
// Solo `import type` de Playwright: nada de Playwright en runtime aquí. No se testea (requiere el portal real).
import type { Page } from "playwright";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import type { BchTransport } from "./client.ts";
import { BCH_HOME_URL_RE, BCH_PORTAL_URL } from "./endpoints.ts";
import { bchAntibotError, bchCaptchaHeadlessError, classifyLoginPage, rutLoginVariants } from "./parse.ts";
import type { LoginPageState } from "./parse.ts";

const GOTO_TIMEOUT_MS = 45_000;
const FORM_WAIT_MS = 30_000;
const RESULT_WAIT_MS = 60_000;
const POLL_MS = 1_000;
const HUMAN_WAIT_MS = 180_000;
const NETWORK_IDLE_MS = 15_000;
const HOME_LOAD_MS = 20_000;

export const BCH_SELECTORS = {
  rut: "#ppriv_per-login-click-input-rut",
  password: "#ppriv_per-login-click-input-password",
  submit: "#ppriv_per-login-click-ingresar-login",
  captcha:
    'iframe[src*="captcha"], iframe[title*="captcha" i]',
} as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const typingDelay = () => 60 + Math.round(Math.random() * 60);

export function pageTransport(page: Page): BchTransport {
  return async ({ method, url, body }) =>
    page.evaluate(
      async ({ url, method, body }) => {
        const r = await fetch(url, {
          method,
          credentials: "include",
          headers:
            body === undefined
              ? { Accept: "application/json" }
              : { Accept: "application/json", "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: r.status, text: await r.text() };
      },
      { url, method, body },
    );
}

export async function loginWithBrowser(
  ctx: ProviderContext,
  rut: string,
  password: string,
): Promise<BchTransport> {
  const { page } = await ctx.browser();
  ctx.log.info("Banco de Chile: abriendo el portal…");
  await page.goto(BCH_PORTAL_URL, { waitUntil: "domcontentloaded", timeout: GOTO_TIMEOUT_MS });

  const snapshot = async (): Promise<LoginPageState> => {
    const frames = page.frames();
    const frameUrls = frames.map((f) => f.url());
    let frameText = "";
    for (const f of frames) {
      if (f === page.mainFrame() || !/_Incapsula_Resource/i.test(f.url())) continue;
      frameText +=
        "\n" +
        (await f
          .locator("body")
          .innerText({ timeout: 2_000 })
          .catch(() => ""));
    }
    const bodyText = await page
      .locator("body")
      .innerText({ timeout: 5_000 })
      .catch(() => "");
    return classifyLoginPage({
      url: page.url(),
      text: bodyText + frameText,
      frameUrls,
      hasRutInput: await page
        .locator(BCH_SELECTORS.rut)
        .isVisible()
        .catch(() => false),
      hasCaptcha: (await page.locator(BCH_SELECTORS.captcha).count().catch(() => 0)) > 0,
    });
  };

  const maintenance = () =>
    new BankSyncError("maintenance", "El portal de Banco de Chile está en mantención. Intenta más tarde.");

  const handleCaptcha = async () => {
    if (!ctx.headful) {
      throw bchCaptchaHeadlessError();
    }
    await ctx.waitForHuman({
      message: "Banco de Chile pide un captcha: resuélvelo en la ventana del navegador",
      done: async () => {
        const s = await snapshot();
        return s === "login_form" || s === "home" || s === "antibot";
      },
      timeoutMs: HUMAN_WAIT_MS,
      kind: "captcha",
    });
  };

  // 1) Esperar a que la página sea reconocible.
  let state: LoginPageState = "unknown";
  const formDeadline = Date.now() + FORM_WAIT_MS;
  while (Date.now() < formDeadline) {
    state = await snapshot();
    if (state !== "unknown") break;
    await sleep(POLL_MS);
  }
  if (state === "unknown") {
    throw new BankSyncError(
      "provider",
      "No apareció el formulario de login de Banco de Chile (¿cambió el portal?). Prueba con --headful y --capture.",
    );
  }
  if (state === "maintenance") throw maintenance();
  if (state === "antibot") throw bchAntibotError(ctx.headful);
  if (state === "captcha") {
    await handleCaptcha();
    state = await snapshot();
    if (state === "antibot") throw bchAntibotError(ctx.headful);
  }

  if (state === "home") {
    ctx.log.info("Sesión restaurada; no hace falta ingresar la clave.");
  } else {
    // 2) Formulario: una sola vez, nunca reintentar.
    await ctx.humanPause();
    const v = rutLoginVariants(rut);
    const rutInput = page.locator(BCH_SELECTORS.rut);
    const pwInput = page.locator(BCH_SELECTORS.password);
    await rutInput.click();
    await rutInput.pressSequentially(v.compact, { delay: typingDelay() });
    const typed = await rutInput.inputValue();
    if (typed.replace(/[^0-9kK]/g, "").toUpperCase() !== v.compact) {
      await rutInput.fill("");
      await rutInput.fill(v.dashed);
    }
    await ctx.humanPause(400, 900);
    await pwInput.click();
    await pwInput.pressSequentially(password, { delay: typingDelay() });
    await ctx.humanPause(500, 1200);
    ctx.log.info("Ingresando con RUT y clave (1 intento)…");
    await page.locator(BCH_SELECTORS.submit).click();

    // 3) Resultado.
    const resultDeadline = Date.now() + RESULT_WAIT_MS;
    let ok = false;
    while (Date.now() < resultDeadline) {
      const s = await snapshot();
      if (s === "home") {
        ok = true;
        break;
      }
      if (s === "auth") {
        throw new BankSyncError(
          "auth",
          "Banco de Chile rechazó el RUT o la clave. No se reintenta para no bloquear tu clave.",
        );
      }
      if (s === "blocked") {
        throw new BankSyncError(
          "blocked",
          "Banco de Chile indica que la clave está bloqueada. Desbloquéala en el banco antes de volver a intentar.",
        );
      }
      if (s === "maintenance") throw maintenance();
      if (s === "antibot") throw bchAntibotError(ctx.headful);
      if (s === "captcha") {
        await handleCaptcha();
      } else if (s === "second_factor") {
        await ctx.waitForHuman({
          message:
            "Banco de Chile pide aprobar el ingreso (Mi Pass u otro segundo factor). Apruébalo en tu celular" +
            (ctx.headful ? " o en el navegador" : ""),
          done: async () => BCH_HOME_URL_RE.test(page.url()),
          timeoutMs: HUMAN_WAIT_MS,
          pollMs: 2_000,
          kind: "second_factor",
        });
      }
      await sleep(POLL_MS);
    }
    if (!ok && !BCH_HOME_URL_RE.test(page.url())) {
      throw new BankSyncError(
        "auth",
        "No se pudo confirmar el ingreso a Banco de Chile. Vuelve a intentar con --headful para ver qué pide el portal.",
      );
    }
  }

  // Antes de la primera consulta: dar tiempo a que el portal termine de inicializar la sesión.
  // Con tope; si vence, se sigue y el reintento del cliente cubre un 5xx pasajero.
  const homeReady = await page
    .waitForURL(BCH_HOME_URL_RE, { waitUntil: "load", timeout: HOME_LOAD_MS })
    .then(() => true)
    .catch(() => false);
  if (!homeReady) ctx.log.debug("Banco de Chile: el home no terminó de cargar a tiempo; se continúa.");
  await page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_MS }).catch(() => {});
  ctx.log.info("Sesión iniciada en Banco de Chile.");
  return pageTransport(page);
}
