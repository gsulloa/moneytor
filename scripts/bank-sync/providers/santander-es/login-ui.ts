// Adaptador Playwright de `SanLoginUi` (Santander España). Único archivo que escribe en la página:
// pressSequentially en documento y clave, un clic en el botón de acceso y la selección del tipo de
// documento. Los locators por rol/nombre accesible atraviesan el shadow DOM abierto. Nunca lanza.
import type { Locator, Page } from "playwright";
import { glosaKey } from "../../../../src/lib/sync-engine/text.ts";
import { SAN_LOGIN, SAN_TIMEOUTS } from "./config.ts";
import type { SanLoginField, SanLoginUi } from "./login.ts";

/** Elige el texto cuya clave normalizada sea igual a la pedida o empiece por ella. */
function pickOption(options: string[], value: string): string | null {
  const want = glosaKey(value);
  if (want === "") return null;
  const keyed = options.map((o) => ({ o, k: glosaKey(o) }));
  return (keyed.find((x) => x.k === want) ?? keyed.find((x) => x.k.startsWith(want)))?.o ?? null;
}

export function createSanLoginUi(page: Page): SanLoginUi {
  const loc: Record<SanLoginField, Locator> = {
    docType: page
      .getByRole("combobox", { name: SAN_LOGIN.docType })
      .or(page.getByLabel(SAN_LOGIN.docType))
      .first(),
    document: page.getByRole("textbox", { name: SAN_LOGIN.document }).first(),
    password: page
      .getByLabel(SAN_LOGIN.password)
      .or(page.locator('input[type="password"]'))
      .first(),
    submit: page.getByRole("button", { name: SAN_LOGIN.submit }).first(),
  };

  return {
    async findForm(timeoutMs) {
      await loc.password.waitFor({ state: "visible", timeout: timeoutMs }).catch(() => null);
      const vis = async (f: SanLoginField) => loc[f].isVisible().catch(() => false);
      return {
        docType: await vis("docType"),
        document: await vis("document"),
        password: await vis("password"),
        submit: await vis("submit"),
      };
    },

    async selectDocType(value, timeoutMs) {
      try {
        const tag = await loc.docType.evaluate((el) => el.tagName, undefined, { timeout: timeoutMs });
        if (tag === "SELECT") {
          const label = pickOption(await loc.docType.locator("option").allInnerTexts(), value);
          if (label === null) return false;
          await loc.docType.selectOption({ label }, { timeout: timeoutMs });
          return true;
        }
        await loc.docType.click({ timeout: timeoutMs });
        const label = pickOption(await page.getByRole("option").allInnerTexts(), value);
        if (label === null) return false;
        await page.getByRole("option", { name: label, exact: true }).first().click({ timeout: timeoutMs });
        return true;
      } catch {
        return false;
      }
    },

    async selectedDocType() {
      try {
        return await loc.docType.evaluate(
          (el) => {
            if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.textContent ?? null;
            if (el instanceof HTMLInputElement) return el.value || null;
            return el.textContent?.trim() || null;
          },
          undefined,
          { timeout: SAN_TIMEOUTS.loginField },
        );
      } catch {
        return null;
      }
    },

    async typeInto(field, value, timeoutMs) {
      try {
        await loc[field].click({ timeout: timeoutMs });
        await loc[field].pressSequentially(value, { delay: 90, timeout: timeoutMs });
        return true;
      } catch {
        return false;
      }
    },

    async submit(timeoutMs) {
      try {
        await loc.submit.click({ timeout: timeoutMs });
        return true;
      } catch {
        return false;
      }
    },

    async loginMessages() {
      try {
        const texts = await page
          .locator('[role="alert"], [aria-live="assertive"], [aria-live="polite"]')
          .allInnerTexts();
        // solo dentro del formulario de login: así no se leen textos fijos del resto de la página
        const errors = await page
          .locator("form")
          .filter({ has: loc.password })
          .getByText(SAN_LOGIN.errorText)
          .allInnerTexts();
        return [...texts, ...errors].join("\n");
      } catch {
        return "";
      }
    },

    async ariaSnapshot() {
      try {
        return await page.locator("body").ariaSnapshot({ timeout: SAN_TIMEOUTS.aria });
      } catch {
        return "";
      }
    },

    async screenshot() {
      try {
        return await page.screenshot({ type: "png", fullPage: false, timeout: 5_000 });
      } catch {
        return null;
      }
    },

    url() {
      return page.url();
    },
  };
}
