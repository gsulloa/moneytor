// Test manual OPCIONAL del adaptador Playwright de Santander (no lo corre `pnpm test`).
// Requiere Chromium en `~/.bank-sync/ms-playwright` (`pnpm bank-sync:schedule install`). Correr con:
//   pnpm exec tsx scripts/bank-sync/providers/santander-es/ui.playwright.ts
// HTML sintético servido con `page.route`: sin red real. Todos los datos son inventados.
import "../../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH
import assert from "node:assert/strict";
import { chromium } from "playwright";
import type { Page } from "playwright";
import type { Logger } from "../../core/provider.ts";
import { SAN_ORIGIN } from "./config.ts";
import { dismissPromoWith, navigateToAccountsWith } from "./session.ts";
import { createSanUi } from "./ui.ts";

const log: Logger = {
  info: () => undefined,
  warn: (m) => console.log(`  warn: ${m}`),
  error: console.error,
  debug: () => undefined,
};

const ACCOUNTS = `<!doctype html><html><body><h1>Cuentas inventadas</h1></body></html>`;

function home(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
}

async function open(page: Page, html: string): Promise<void> {
  await page.route(`${SAN_ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      contentType: "text/html",
      body: path.startsWith("/oneweb/accounts") ? ACCOUNTS : html,
    });
  });
  await page.goto(`${SAN_ORIGIN}/oneweb/global-position`);
}

const LOGOUT = `<header><button onclick="window.loggedOut=true">Cerrar sesión</button></header>`;
const PROMO = `<div role="dialog" style="position:fixed;top:50px;left:50px;width:300px;height:200px;background:#fff;z-index:10">
  Seguro inventado <button aria-label="Cerrar" onclick="this.parentElement.remove()">x</button>
  <button onclick="window.accepted=true">Lo quiero</button></div>`;
const NOOP = async (): Promise<void> => {};

async function main(): Promise<void> {
  const browser = await chromium.launch();
  const run = async (name: string, fn: (page: Page) => Promise<void>) => {
    const page = await browser.newPage();
    try {
      await fn(page);
      console.log(`OK ${name}`);
    } catch (e) {
      console.error(`FALLA ${name}:`, e);
      process.exitCode = 1;
    } finally {
      await page.close();
    }
  };
  try {
    await run("1) modal de publicidad se cierra sin aceptar ni cerrar sesión", async (page) => {
      await open(page, home(`${LOGOUT}${PROMO}`));
      const r = await dismissPromoWith(createSanUi(page), { log });
      assert.equal(r, "closed");
      assert.equal(await page.evaluate("window.accepted"), undefined);
      assert.equal(await page.evaluate("window.loggedOut"), undefined);
    });
    await run("2) diálogo de código SMS no se toca", async (page) => {
      await open(page, home(`<div role="dialog">Introduce el código SMS <button aria-label="Cerrar">x</button></div>`));
      assert.equal(await createSanUi(page).promoVisible(), false);
    });
    await run("3) barra superior con desplegable", async (page) => {
      await open(
        page,
        home(`<nav><button onclick="document.getElementById('d').hidden=false">Cuentas</button>
          <div id="d" hidden><a href="/oneweb/accounts">Mis cuentas</a></div></nav>`),
      );
      const r = await navigateToAccountsWith(createSanUi(page), NOOP);
      assert.equal(r.route, "top");
    });
    await run("4) menú lateral", async (page) => {
      await open(
        page,
        home(`<button onclick="document.getElementById('m').hidden=false">Menú</button>
          <div id="m" hidden><button onclick="document.getElementById('s').hidden=false">Cuentas</button>
          <div id="s" hidden><a role="menuitem" href="/oneweb/accounts" aria-label="Cuentas, enlace de navegación">Cuentas</a></div></div>`),
      );
      const r = await navigateToAccountsWith(createSanUi(page), NOOP);
      assert.equal(r.route, "side");
    });
    await run("5) el modal reaparece al clicar Cuentas (handler instalado)", async (page) => {
      await open(
        page,
        home(`<nav><button id="c">Cuentas</button><a id="o" href="/oneweb/accounts" hidden>Mis cuentas</a></nav>
          <script>document.getElementById('c').addEventListener('click',()=>{
            document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(PROMO)});
            document.getElementById('o').hidden=false;});</script>`),
      );
      const ui = createSanUi(page);
      await ui.installPromoHandler();
      const r = await navigateToAccountsWith(ui, NOOP);
      await ui.removePromoHandler();
      assert.equal(r.route, "top");
    });
  } finally {
    await browser.close();
  }
}

void main();
