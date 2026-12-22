// Adaptador Playwright de `SanLoginUi` (Santander España). Único archivo que escribe en la página:
// pressSequentially en documento y clave, un clic en el botón de acceso y la selección del tipo de
// documento. Los locators por rol/nombre accesible atraviesan el shadow DOM abierto. Nunca lanza.
import type { Locator, Page } from "playwright";
import { SAN_LOGIN, SAN_TIMEOUTS } from "./config.ts";
import { glosaKey } from "../../../../src/lib/sync-engine/text.ts";
import { docTypeFromAccessibleName, mentionsManyDocTypes, pickOption } from "./login.ts";
import type { SanLoginField, SanLoginUi } from "./login.ts";

/** Roles probados (en orden) dentro de un popup identificado como tal. */
const POPUP_ROLES = ["option", "menuitem", "listitem", "button", "link"] as const;
/** Popups con rol propio o enlazados por aria-controls/aria-owns. */
const POPUP_CSS = '[role="listbox"], [role="menu"], [role="dialog"]';

type Found = { locator: Locator; label: string };

/** Busca dentro de `scope` la opción pedida; solo se leen nombres de elementos del scope. */
async function findIn(
  scope: Locator,
  roles: readonly (typeof POPUP_ROLES)[number][],
  value: string,
  before: Set<string> | null,
): Promise<Found | null> {
  for (const role of roles) {
    const names = (await scope.getByRole(role).allInnerTexts())
      .map((t) => t.replace(/\s+/g, " ").trim())
      .filter((t) => t !== "" && !before?.has(t));
    const label = pickOption(names, value);
    if (label !== null) {
      // hasText (y no name): `listitem` no se nombra por su contenido.
      const exact = new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
      return { locator: scope.getByRole(role).filter({ hasText: exact }).first(), label };
    }
  }
  return null;
}

type Box = { x: number; y: number; width: number; height: number };

/** ¿La caja del candidato cae en la zona del popup bajo el combobox? Solape horizontal y vertical acotado. */
export function inPopupZone(box: Box, cb: Box): boolean {
  const cbBottom = cb.y + cb.height;
  const { above, below } = SAN_LOGIN.popupZone;
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.y >= cbBottom - above &&
    box.y <= cbBottom + below &&
    box.x < cb.x + cb.width &&
    box.x + box.width > cb.x
  );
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

  let lastSource: string | null = null;
  let lastAriaName: string | null = null;

  /**
   * Tipo elegido, sin abrirlo. 1) valor visible propio del combobox (primer p/span hijo visible fuera de
   * popups, o la primera línea de innerText; nunca `textContent`, que incluye opciones ocultas); 2) respaldo:
   * nombre accesible (sufijo tras «Documento seleccionado»), que el sitio no siempre actualiza. Si ambos
   * existen y difieren gana el visible y el del nombre queda en `docTypeAriaName`. Una lectura que nombra
   * varios tipos conocidos se descarta (null: no verificada).
   */
  async function readDocType(): Promise<string | null> {
    lastSource = null;
    lastAriaName = null;
    const done = (value: string | null, source: string): string | null => {
      if (value === null || value.trim() === "" || mentionsManyDocTypes(value)) return null;
      lastSource = source;
      return value.trim();
    };
    try {
      // Con varios nodos candidatos, prioriza el de rol combobox.
      const combo = page.getByRole("combobox", { name: SAN_LOGIN.docType });
      const target = (await combo.count().catch(() => 0)) > 0 ? combo.first() : loc.docType;
      const own = await target.evaluate(
        (el) => {
          if (el instanceof HTMLSelectElement) return { v: el.selectedOptions[0]?.textContent ?? "", s: "select" };
          if (el instanceof HTMLInputElement) return { v: el.value, s: "input" };
          for (const c of Array.from(el.querySelectorAll("p, span"))) {
            // Sin helper con nombre: tsx inyecta `__name`, que no existe en la página.
            let hidden = false;
            for (let p: Element | null = c; p && p !== el; p = p.parentElement) {
              if (
                p.matches('[role="listbox"], [role="menu"], [role="dialog"], [aria-hidden="true"], ul, ol') ||
                getComputedStyle(p).display === "none"
              ) {
                hidden = true;
                break;
              }
            }
            if (hidden) continue;
            const r = c.getBoundingClientRect();
            const t = ((c as HTMLElement).innerText ?? "").trim();
            if (r.width > 0 && r.height > 0 && t !== "") return { v: t.split("\n")[0].trim(), s: "visible-value" };
          }
          const first = (el as HTMLElement).innerText
            ?.split("\n")
            .map((l) => l.trim())
            .find((l) => l !== "");
          return { v: first ?? "", s: "visible-value" };
        },
        undefined,
        { timeout: SAN_TIMEOUTS.loginField },
      );
      const attrName = await target
        .evaluate(
          (el) => {
            const label = el.getAttribute("aria-label");
            if (label) return label;
            const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
            const root = el.getRootNode() as Document | ShadowRoot;
            return ids
              .map((id) => root.getElementById?.(id)?.textContent ?? "")
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
          },
          undefined,
          { timeout: SAN_TIMEOUTS.loginField },
        )
        .catch(() => "");
      let fromName = attrName ? docTypeFromAccessibleName(attrName) : null;
      if (!fromName) {
        const snap = await target.ariaSnapshot({ timeout: SAN_TIMEOUTS.aria }).catch(() => "");
        const name = /^\s*- combobox "((?:[^"\\]|\\.)*)"/.exec(snap)?.[1];
        fromName = name ? docTypeFromAccessibleName(name.replace(/\\(.)/g, "$1")) : null;
      }
      const visible = own.v.trim();
      if (visible !== "") {
        const byVisible = done(visible, own.s);
        if (byVisible && fromName && glosaKey(fromName) !== glosaKey(byVisible)) lastAriaName = fromName.trim();
        return byVisible;
      }
      return done(fromName, "aria-name");
    } catch {
      return null;
    }
  }

  /** Capa por texto visible: popups sin rol ni ARIA (aria-hidden, portal). Solo textos de la zona bajo el combobox. */
  async function findByText(value: string): Promise<Locator | null> {
    const cbBox = await loc.docType.boundingBox({ timeout: 1_000 }).catch(() => null);
    const cbHandle = await loc.docType.elementHandle({ timeout: 1_000 }).catch(() => null);
    if (!cbBox || !cbHandle) return null;
    const names = [...new Set([...SAN_LOGIN.docOptions, value])];
    const found = new Map<string, Locator>();
    for (const name of names) {
      const all = await page.getByText(name, { exact: true }).all();
      for (const cand of all) {
        if (!(await cand.isVisible().catch(() => false))) continue;
        const inside = await cand
          .evaluate((el, cb) => el === cb || cb.contains(el), cbHandle, { timeout: 1_000 })
          .catch(() => true);
        if (inside) continue;
        const box = await cand.boundingBox({ timeout: 1_000 }).catch(() => null);
        if (!box || !inPopupZone(box, cbBox)) continue;
        if (!found.has(name)) found.set(name, cand);
      }
    }
    const label = pickOption([...found.keys()], value);
    return label === null ? null : (found.get(label) ?? null);
  }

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
        // Combobox propio: si ya muestra el tipo pedido no se abre.
        const current = await readDocType();
        if (current !== null && glosaKey(current) === glosaKey(value)) return true;
        // Textos de `li` visibles antes de abrir: sin rol de popup solo cuentan los nuevos.
        const before = new Set(
          (await page.locator("ul, ol").getByRole("listitem").allInnerTexts()).map((t) =>
            t.replace(/\s+/g, " ").trim(),
          ),
        );
        await loc.docType.click({ timeout: timeoutMs });
        const ctl =
          (await loc.docType.getAttribute("aria-controls", { timeout: 1_000 }).catch(() => null)) ||
          (await loc.docType.getAttribute("aria-owns", { timeout: 1_000 }).catch(() => null));
        const scopes: { scope: Locator; roles: readonly (typeof POPUP_ROLES)[number][]; diff: boolean }[] = [];
        if (ctl) {
          for (const id of ctl.split(/\s+/).filter(Boolean)) {
            scopes.push({ scope: page.locator(`[id="${id.replace(/["\\]/g, "\\$&")}"]`), roles: POPUP_ROLES, diff: false });
          }
        }
        scopes.push({ scope: page.locator(POPUP_CSS), roles: POPUP_ROLES, diff: false });
        // Popup sin rol: solo los `li` que aparecieron al abrir (nunca botones ni enlaces de la página).
        scopes.push({ scope: page.locator("ul, ol"), roles: ["listitem"], diff: true });
        for (const s of scopes) {
          const found = await findIn(s.scope, s.roles, value, s.diff ? before : null);
          if (found) {
            await found.locator.click({ timeout: timeoutMs });
            return true;
          }
        }
        const byText = await findByText(value);
        if (byText) {
          await byText.click({ timeout: timeoutMs });
          return true;
        }
        return false; // el popup queda abierto para el diagnóstico
      } catch {
        return false;
      }
    },

    async selectedDocType() {
      return readDocType();
    },

    docTypeSource() {
      return lastSource;
    },

    docTypeAriaName() {
      return lastAriaName;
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

    async popupHtml() {
      try {
        const cb = await loc.docType.boundingBox({ timeout: 1_000 });
        if (!cb) return "";
        const { above, below } = SAN_LOGIN.popupZone;
        // Solo elementos con texto propio en la zona bajo el combobox; atributos de estructura, nunca valores.
        return await page.evaluate(
          ({ cb, above, below }) => {
            const out: string[] = [];
            const walk = (root: Document | ShadowRoot | Element) => {
              for (const el of Array.from(root.querySelectorAll("*"))) {
                if (el.shadowRoot) walk(el.shadowRoot);
                if (["SCRIPT", "STYLE", "INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) continue;
                const own = Array.from(el.childNodes)
                  .filter((n) => n.nodeType === 3)
                  .map((n) => n.textContent ?? "")
                  .join(" ")
                  .replace(/\s+/g, " ")
                  .trim();
                if (own === "") continue;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                if (r.top < cb.y + cb.height - above || r.top > cb.y + cb.height + below) continue;
                if (r.left >= cb.x + cb.width || r.right <= cb.x) continue;
                const attrs = ["role", "aria-hidden", "aria-selected", "aria-checked", "class"]
                  .map((a) => (el.hasAttribute(a) ? ` ${a}="${(el.getAttribute(a) ?? "").replace(/"/g, "'")}"` : ""))
                  .join("");
                const t = own.replace(/[<>&]/g, "");
                out.push(`<${el.tagName.toLowerCase()}${attrs}>${t.slice(0, 80)} [${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}]</${el.tagName.toLowerCase()}>`);
              }
            };
            walk(document);
            return out.join("\n");
          },
          { cb, above, below },
        );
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
