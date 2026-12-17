// Adaptador Playwright de `SanUi` (Santander España). Solo clics en targets fijos y en el cerrar del
// modal de publicidad; nunca teclado ni aceptar ofertas. Se prueba a mano con `ui.playwright.ts`.
import type { Locator, Page } from "playwright";
import {
  SAN_MENU_ACCOUNTS_BUTTON,
  SAN_MENU_ACCOUNTS_ITEM,
  SAN_NAV,
  SAN_PROMO,
  SAN_TIMEOUTS,
} from "./config.ts";
import { isAccountsUrl, isForbiddenClick } from "./parse.ts";
import type { SanTarget, SanUi } from "./session.ts";

export function createSanUi(page: Page): SanUi {
  const promoDialog = page
    .locator(SAN_PROMO.dialogCss)
    .filter({ hasNotText: SAN_PROMO.skipText })
    .filter({ visible: true })
    .first();
  const promoClose = promoDialog
    .getByRole("button", { name: SAN_PROMO.closeName })
    .or(promoDialog.locator(SAN_PROMO.closeCss))
    .filter({ hasNotText: SAN_PROMO.neverText })
    .first();

  const targets: Record<SanTarget, Locator> = {
    topTrigger: page
      .getByRole("button", { name: SAN_NAV.topTrigger, exact: true })
      .or(page.getByRole("link", { name: SAN_NAV.topTrigger, exact: true }))
      .or(page.getByRole("menuitem", { name: SAN_NAV.topTrigger, exact: true }))
      .filter({ visible: true })
      .first(),
    topOption: page
      .getByRole("menuitem", { name: SAN_NAV.accountsOption })
      .or(page.getByRole("link", { name: SAN_NAV.accountsOption }))
      .filter({ visible: true })
      .first(),
    sideMenu: page.getByRole("button", { name: SAN_NAV.menuButton }).filter({ visible: true }).first(),
    // Supuesto: el panel lateral va después de la cabecera en el DOM; el aria.yml del diagnóstico lo confirma.
    sideSection: page
      .getByRole("button", { name: SAN_MENU_ACCOUNTS_BUTTON, exact: true })
      .filter({ visible: true })
      .last(),
    sideItem: page
      .getByRole("menuitem", { name: SAN_MENU_ACCOUNTS_ITEM, exact: true })
      .filter({ visible: true })
      .first(),
  };

  async function clickPromoClose(): Promise<boolean> {
    if (!(await promoClose.isVisible().catch(() => false))) return false;
    const parts = await Promise.all([
      promoClose.getAttribute("aria-label", { timeout: 2_000 }).catch(() => ""),
      promoClose.getAttribute("title", { timeout: 2_000 }).catch(() => ""),
      promoClose.innerText({ timeout: 2_000 }).catch(() => ""),
    ]);
    if (isForbiddenClick(parts.filter((p) => p).join(" "))) return false;
    return promoClose.click({ timeout: 5_000 }).then(
      () => true,
      () => false,
    );
  }

  return {
    url: () => page.url(),
    click: (t, ms) =>
      targets[t].click({ timeout: ms }).then(
        () => true,
        () => false,
      ),
    isVisible: (t) => targets[t].isVisible().catch(() => false),
    async waitForAccounts(ms) {
      if (isAccountsUrl(page.url())) return true;
      return page.waitForURL((u) => isAccountsUrl(u.href), { timeout: ms, waitUntil: "commit" }).then(
        () => true,
        () => false,
      );
    },
    promoVisible: () => promoDialog.isVisible().catch(() => false),
    waitPromoVisible: (ms) =>
      promoDialog.waitFor({ state: "visible", timeout: ms }).then(
        () => true,
        () => false,
      ),
    waitPromoHidden: (ms) =>
      promoDialog.waitFor({ state: "hidden", timeout: ms }).then(
        () => true,
        () => false,
      ),
    clickPromoClose,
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
    ariaSnapshot: () =>
      page
        .locator("body")
        .ariaSnapshot({ timeout: SAN_TIMEOUTS.aria })
        .catch(() => ""),
  };
}
