// Adaptador Playwright de `SanUi` (Santander España). Solo clics en targets fijos y en la «X» del aviso
// publicitario (detectado por geometría en la página y sus iframes); nunca teclado ni aceptar ofertas.
// El único script que corre en la página es de solo lectura de layout (marca atributos data-bs-*).
// Se prueba a mano con `ui.playwright.ts`.
import type { Frame, Locator, Page } from "playwright";
import { safeUrlPath } from "../../core/diagnostics.ts";
import { SAN_NAV, SAN_PROMO, SAN_TIMEOUTS } from "./config.ts";
import { isAccountsUrl, isForbiddenClick } from "./parse.ts";
import { choosePromoClose, isPromoOverlay } from "./promo.ts";
import type { PromoDom } from "./promo.ts";
import type { PromoCloseResult, SanSnapshots, SanTarget, SanUi } from "./session.ts";

type CollectArgs = { child: boolean; max: number; navSel: string; skipSrc: string; skipFlags: string };

/**
 * Autocontenida: se serializa y corre en la página. Solo lee layout y marca atributos. Sin funciones con
 * nombre anidadas: el transpilador (tsx/esbuild) inyectaría `__name`, que no existe en la página.
 */
function collectPromoDom(args: CollectArgs): PromoDom | null {
  document.querySelectorAll("[data-bs-promo]").forEach((e) => e.removeAttribute("data-bs-promo"));
  document.querySelectorAll("[data-bs-promo-c]").forEach((e) => e.removeAttribute("data-bs-promo-c"));
  const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
  if (!hit) return null;
  if (hit.tagName === "IFRAME" && !args.child) return null;
  let root: Element | null = null;
  for (let el: Element | null = hit; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const role = el.getAttribute("role");
    if (
      getComputedStyle(el).position === "fixed" ||
      role === "dialog" ||
      role === "alertdialog" ||
      el.getAttribute("aria-modal") === "true"
    ) {
      root = el;
    }
  }
  if (!root) {
    if (!args.child) return null;
    root = document.body;
  }
  const found: Element[] = [];
  const strongSet = new Set<Element>();
  root
    .querySelectorAll('button, a, [role="button"], [onclick], [tabindex], svg, img, span, i, div')
    .forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return;
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute("role");
      const ti = el.getAttribute("tabindex");
      const strong =
        tag === "button" ||
        tag === "a" ||
        role === "button" ||
        el.hasAttribute("onclick") ||
        (ti !== null && ti !== "-1");
      // `cursor` se hereda: solo cuenta si el padre no lo tiene (si no, todo hijo de una tarjeta clicable lo sería)
      const parent = el.parentElement;
      const weak = cs.cursor === "pointer" && !(parent && getComputedStyle(parent).cursor === "pointer");
      if (!strong && !weak) return;
      strongSet.add(el);
      found.push(el);
    });
  // los que tienen señal propia se conservan aunque su contenedor sea clicable
  const outer = found.filter((el) => strongSet.has(el) || !found.some((o) => o !== el && o.contains(el)));
  const candidates = outer.slice(0, args.max).map((el, i) => {
    el.setAttribute("data-bs-promo-c", String(i));
    const r = el.getBoundingClientRect();
    const href = el.tagName.toLowerCase() === "a" ? (el.getAttribute("href") ?? "") : "";
    return {
      i,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") ?? "",
      name: (el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.getAttribute("alt") ?? "")
        .trim()
        .slice(0, 80),
      text: ((el as HTMLElement).innerText ?? "").trim().slice(0, 80),
      attrs: `${el.getAttribute("class") ?? ""} ${el.id} ${el.getAttribute("data-testid") ?? ""}`
        .toLowerCase()
        .slice(0, 200),
      navLink: href !== "" && !href.startsWith("#") && !href.toLowerCase().startsWith("javascript:"),
      box: { x: r.x, y: r.y, w: r.width, h: r.height },
    };
  });
  root.setAttribute("data-bs-promo", "1");
  const rootEl = root as HTMLElement;
  const rr = root.getBoundingClientRect();
  return {
    frame: args.child ? "child" : "main",
    viewport: { w: window.innerWidth, h: window.innerHeight },
    root: {
      label: root.getAttribute("aria-label") ?? "",
      role: root.getAttribute("role") ?? "",
      text: (rootEl.innerText ?? "").slice(0, 500),
      skip: new RegExp(args.skipSrc, args.skipFlags).test(rootEl.innerText ?? ""),
      // el body de un iframe ocupa todo su viewport aunque su contenido sea más bajo
      box:
        root === document.body
          ? { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }
          : { x: rr.x, y: rr.y, w: rr.width, h: rr.height },
      fixed: getComputedStyle(root).position === "fixed",
      ariaModal: root.getAttribute("aria-modal") === "true",
      ariaHidden: !!root.closest('[aria-hidden="true"]'),
      hasNav:
        root.matches(args.navSel) || !!root.querySelector(args.navSel) || !!root.closest(args.navSel),
    },
    candidates,
  };
}

export function createSanUi(page: Page): SanUi {
  // Capa accesible: getByRole excluye lo oculto para accesibilidad (aria-hidden), así un contenedor que
  // queda en el DOM tras cerrar el aviso no cuenta. Excluye el panel «Menú», diálogos de seguridad y
  // navegación. También es el Locator que exige addLocatorHandler.
  const notMenu = new RegExp(`^(?!${SAN_PROMO.menuLabel.source})`, SAN_PROMO.menuLabel.flags);
  const promoDialog = page
    .getByRole("alertdialog", { name: notMenu })
    .or(page.getByRole("dialog", { name: notMenu }))
    .filter({ hasNotText: SAN_PROMO.skipText })
    .filter({ hasNot: page.locator(SAN_PROMO.navExclude) })
    .filter({ visible: true })
    .first();

  const mainNav = page.getByRole("navigation", { name: SAN_NAV.mainNav, exact: true });
  const topTrigger = mainNav
    .getByRole("button", { name: SAN_NAV.topTrigger, exact: true })
    .or(page.getByRole("button", { name: SAN_NAV.topTrigger, exact: true }))
    .filter({ visible: true })
    .first();
  const productsGroup = page
    .getByRole("main")
    .getByRole("button", { name: SAN_NAV.productsGroup })
    .filter({ visible: true })
    .first();
  const targets: Record<SanTarget, Locator> = {
    topTrigger,
    topOption: mainNav
      .getByRole("menuitem", { name: SAN_NAV.accountsOption })
      .or(mainNav.getByRole("link", { name: SAN_NAV.accountsOption }))
      .or(page.getByRole("menu").getByRole("menuitem", { name: SAN_NAV.accountsOption }))
      .or(page.getByRole("menu").getByRole("link", { name: SAN_NAV.accountsOption }))
      .filter({ visible: true })
      .first(),
    topClose: topTrigger.and(page.locator('[aria-expanded="true"]')),
    productsGroup,
    // Heading nivel 4 que sigue al grupo de cuentas: el nombre del producto.
    productItem: productsGroup.locator(
      'xpath=following::*[self::h4 or (@role="heading" and @aria-level="4")][1]',
    ),
  };

  async function describe(frame: Frame, child: boolean): Promise<PromoDom | null> {
    return frame
      .evaluate(collectPromoDom, {
        child,
        max: SAN_PROMO.geometry.maxCandidates,
        navSel: SAN_PROMO.navExclude,
        skipSrc: SAN_PROMO.skipText.source,
        skipFlags: SAN_PROMO.skipText.flags,
      })
      .catch(() => null);
  }

  /** Capa geométrica: busca el aviso en la página y en iframes que cubren el centro del viewport. */
  async function scan(): Promise<{ frame: Frame; dom: PromoDom } | null> {
    try {
      const main = page.mainFrame();
      const mainDom = await describe(main, false);
      if (mainDom && isPromoOverlay(mainDom)) return { frame: main, dom: mainDom };
      const vp =
        page.viewportSize() ??
        (await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })).catch(() => null));
      const size = vp && "width" in vp ? { w: vp.width, h: vp.height } : vp;
      if (!size) return null;
      const frames = page.frames().filter((f) => f !== main).slice(0, 10);
      for (const frame of frames) {
        const box = await (await frame.frameElement().catch(() => null))?.boundingBox();
        if (!box) continue;
        const cx = size.w / 2;
        const cy = size.h / 2;
        if (cx < box.x || cx > box.x + box.width || cy < box.y || cy > box.y + box.height) continue;
        const dom = await describe(frame, true);
        if (dom && isPromoOverlay(dom)) return { frame, dom };
      }
    } catch {
      // sin aviso detectable
    }
    return null;
  }

  // Visible: capa accesible, o capa geométrica (que ignora lo marcado aria-hidden y cubre iframes hijos).
  async function promoVisible(): Promise<boolean> {
    if (await promoDialog.isVisible().catch(() => false)) return true;
    return (await scan()) !== null;
  }

  /** Capa accesible: el botón «Cerrar» (nombre exacto) dentro del diálogo. */
  async function clickCloseByRole(): Promise<"clicked_role" | null> {
    const btn = promoDialog.getByRole("button", { name: SAN_PROMO.closeName }).first();
    // El aviso entra con animación: espera a que el botón sea visible y estable (prueba sin clic).
    const ready = await btn.waitFor({ state: "visible", timeout: 1_500 }).then(
      () => true,
      () => false,
    );
    if (!ready) return null;
    if (!(await btn.click({ trial: true, timeout: 2_000 }).then(() => true, () => false))) return null;
    const parts = await Promise.all([
      btn.getAttribute("aria-label", { timeout: 2_000 }).catch(() => ""),
      btn.getAttribute("title", { timeout: 2_000 }).catch(() => ""),
      btn.innerText({ timeout: 2_000 }).catch(() => ""),
    ]);
    const label = parts.filter((p) => p).join(" ");
    if (isForbiddenClick(label)) return null;
    return btn.click({ timeout: 3_000 }).then(
      () => "clicked_role" as const,
      () => null,
    );
  }

  async function poll(ms: number, until: boolean): Promise<boolean> {
    const end = Date.now() + ms;
    for (;;) {
      if ((await promoVisible()) === until) return true;
      if (Date.now() >= end) return false;
      await page.waitForTimeout(SAN_TIMEOUTS.promoPoll).catch(() => {});
    }
  }

  let promoAria = "";
  let promoHtml = "";
  let navAria = "";
  let lastClose: PromoCloseResult | null = null;

  async function clickPromoClose(): Promise<PromoCloseResult> {
    const result = await (async (): Promise<PromoCloseResult> => {
      const byRole = await clickCloseByRole();
      if (byRole === "clicked_role") return byRole;
      const s = await scan();
      if (!s) return "no_overlay";
      const pick = choosePromoClose(s.dom);
      if (!pick) return "no_candidate";
      const loc = s.frame.locator(`[data-bs-promo-c="${pick.i}"]`).first();
      const parts = await Promise.all([
        loc.getAttribute("aria-label", { timeout: 2_000 }).catch(() => ""),
        loc.getAttribute("title", { timeout: 2_000 }).catch(() => ""),
        loc.innerText({ timeout: 2_000 }).catch(() => ""),
      ]);
      if (isForbiddenClick(parts.filter((p) => p).join(" "))) return "no_candidate";
      return loc.click({ timeout: 5_000 }).then(
        () => `clicked_${pick.how}` as PromoCloseResult,
        () => "click_failed" as PromoCloseResult,
      );
    })().catch(() => "click_failed" as PromoCloseResult);
    lastClose = result;
    return result;
  }

  const bodyAria = (frame: Frame): Promise<string> =>
    frame
      .locator("body")
      .ariaSnapshot({ timeout: SAN_TIMEOUTS.aria })
      .catch(() => "");

  async function snapshot(kind: "promo" | "nav"): Promise<void> {
    try {
      if (kind === "nav") {
        navAria = await bodyAria(page.mainFrame());
        return;
      }
      const s = await scan();
      const parts = ["# frame: main", await bodyAria(page.mainFrame())];
      if (s && s.dom.frame === "child") {
        parts.push(`# frame: ${safeUrlPath(s.frame.url())}`, await bodyAria(s.frame));
      }
      promoAria = parts.join("\n");
      promoHtml = s
        ? await s.frame
            .locator("[data-bs-promo]")
            .first()
            .evaluate((el) => el.outerHTML)
            .catch(() => "")
        : "";
    } catch {
      // el diagnóstico es opcional
    }
  }

  return {
    url: () => page.url(),
    async click(t, ms) {
      if (t === "productItem") {
        const txt = await targets.productItem.innerText({ timeout: 2_000 }).catch(() => "");
        if (isForbiddenClick(txt) || SAN_NAV.productsGroup.test(txt)) return false;
      }
      return targets[t].click({ timeout: ms }).then(
        () => true,
        () => false,
      );
    },
    isVisible: (t) => targets[t].isVisible().catch(() => false),
    async waitForAccounts(ms) {
      if (isAccountsUrl(page.url())) return true;
      return page.waitForURL((u) => isAccountsUrl(u.href), { timeout: ms, waitUntil: "commit" }).then(
        () => true,
        () => false,
      );
    },
    promoVisible,
    waitPromoVisible: (ms) => poll(ms, true),
    waitPromoHidden: (ms) => poll(ms, false),
    clickPromoClose,
    snapshot,
    diagSnapshots: (): SanSnapshots => ({ promoAria, promoHtml, navAria, promoClose: lastClose }),
    async installPromoHandler() {
      await page
        .addLocatorHandler(
          promoDialog,
          async () => {
            await clickPromoClose();
          },
          { times: 3, noWaitAfter: true },
        )
        .catch(() => {});
    },
    async removePromoHandler() {
      await page.removeLocatorHandler(promoDialog).catch(() => {});
    },
    ariaSnapshot: () => bodyAria(page.mainFrame()),
    wait: (ms) => page.waitForTimeout(ms).catch(() => {}),
  };
}
