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

const CARD = `<div style="position:absolute;top:25%;left:25%;width:50%;height:50%;background:#fff">
  <div style="float:left;width:30%;height:100%;background:#999"></div>
  <h2>Seguro inventado</h2><p>Texto de la oferta inventada.</p>
  <button onclick="window.accepted=true">Lo quiero</button>`;
const X_SPAN = `<span class="ico" style="position:absolute;top:8px;right:8px;width:24px;height:24px;cursor:pointer" onclick="document.getElementById('promo').remove()"><svg width="24" height="24"><path d="M0 0L24 24"/></svg></span>`;

function home(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
}

async function open(page: Page, html: string): Promise<void> {
  await page.route(`${SAN_ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/oneweb/promo-frame")) {
      return route.fulfill({
        contentType: "text/html",
        body: home(`<div style="padding:20px"><h2>Seguro inventado</h2>
          <button onclick="window.accepted=true">Lo quiero</button>
          <span class="ico" style="position:absolute;top:8px;right:8px;width:24px;height:24px;cursor:pointer"
            onclick="parent.document.querySelector('iframe').remove()"><svg width="24" height="24"><path d="M0 0L24 24"/></svg></span></div>`),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: path.startsWith("/oneweb/accounts") ? ACCOUNTS : html,
    });
  });
  await page.goto(`${SAN_ORIGIN}/oneweb/global-position`);
}

const LOGOUT = `<header><button onclick="window.loggedOut=true">Cerrar sesión</button></header>`;
const OVERLAY = `<div id="promo" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10">${CARD}</div>${X_SPAN}</div>`;
const PROMO_DIALOG = `<div role="dialog" style="position:fixed;top:50px;left:50px;width:300px;height:200px;background:#fff;z-index:10">
  Seguro inventado <button aria-label="Cerrar" onclick="this.parentElement.remove()">x</button>
  <button onclick="window.accepted=true">Lo quiero</button></div>`;
const NOOP = async (): Promise<void> => {};
const TOP_BAR = (option: string) => `<nav aria-label="mainMenuContainer"><button>Menú</button><a href="#">Inicio</a>
  <button aria-expanded="false" onclick="document.getElementById('d').hidden=false;this.setAttribute('aria-expanded','true')">Cuentas</button>
  <a href="#">Tarjetas</a><div id="d" hidden>${option}</div></nav>`;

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
    await run("1) aviso sin role=dialog con X sin nombre", async (page) => {
      await open(page, home(`${LOGOUT}${OVERLAY}`));
      const r = await dismissPromoWith(createSanUi(page), { log });
      assert.equal(r, "closed");
      assert.equal(await page.evaluate("window.accepted"), undefined);
      assert.equal(await page.evaluate("window.loggedOut"), undefined);
    });
    await run("2) aviso en iframe", async (page) => {
      await open(
        page,
        home(`<iframe src="/oneweb/promo-frame" style="position:fixed;inset:10%;width:80%;height:80%;border:0;z-index:10"></iframe>`),
      );
      const r = await dismissPromoWith(createSanUi(page), { log });
      assert.equal(r, "closed");
    });
    await run("3) panel Menú abierto no es un aviso", async (page) => {
      await open(
        page,
        home(`<div role="menu"><div role="dialog" aria-label="Menú" style="position:fixed;left:0;top:0;width:60%;height:100%"><nav aria-label="menuItem"><button>Contratar</button></nav></div></div>`),
      );
      const ui = createSanUi(page);
      assert.equal(await ui.promoVisible(), false);
      assert.equal(await dismissPromoWith(ui, { log, appearMs: 1000 }), "none");
    });
    await run("4) diálogo de código SMS no se toca", async (page) => {
      await open(
        page,
        home(`<div role="dialog" style="position:fixed;top:25%;left:25%;width:50%;height:50%">Introduce el código SMS <button aria-label="Cerrar">x</button></div>`),
      );
      assert.equal(await createSanUi(page).promoVisible(), false);
    });
    await run("5) aviso cuya X no hace nada: espera al usuario", async (page) => {
      const stuck = home(
        `<div id="promo" style="position:fixed;inset:0;z-index:10"><div style="position:absolute;top:25%;left:25%;width:50%;height:50%;background:#fff">Seguro inventado<button onclick="window.accepted=true">Lo quiero</button><span class="ico" style="position:absolute;top:8px;right:8px;width:24px;height:24px;cursor:pointer"></span></div></div>`,
      );
      await open(page, stuck);
      const closes = await dismissPromoWith(createSanUi(page), {
        log,
        hideMs: 500,
        waitHuman: async (_m, done) => {
          await page.evaluate("document.getElementById('promo').remove()");
          assert.equal(await done(), true);
        },
      });
      assert.equal(closes, "closed_by_user");
      await page.reload();
      const fails = await dismissPromoWith(createSanUi(page), {
        log,
        hideMs: 500,
        waitHuman: async () => {
          throw new Error("vencida");
        },
      });
      assert.equal(fails, "still_visible");
      assert.equal(await page.evaluate("window.accepted"), undefined);
    });
    await run("6) barra superior: «Abrir cuenta» nunca se clica", async (page) => {
      await open(
        page,
        home(
          TOP_BAR(
            `<a href="/oneweb/contratar" onclick="window.contract=true">Abrir cuenta</a><a href="/oneweb/accounts">Mis cuentas</a>`,
          ),
        ),
      );
      const r = await navigateToAccountsWith(createSanUi(page), NOOP);
      assert.equal(r.route, "top");
      assert.equal(await page.evaluate("window.contract"), undefined);
    });
    await run("7) «Tus productos»", async (page) => {
      await open(
        page,
        home(`${TOP_BAR("")}<main><h2>Tus productos</h2><button><h3>1 Cuenta</h3></button><button aria-label="Produto"></button>
          <h4 onclick="location.href='/oneweb/accounts'">Cuenta inventada</h4><button><h3>1 Tarjeta</h3></button></main>`),
      );
      const r = await navigateToAccountsWith(createSanUi(page), NOOP);
      assert.equal(r.route, "products");
      assert.ok(r.trace.includes("top:topOption:fail"));
      assert.ok(r.trace.includes("top:topClose:ok"));
    });
    await run("8) el aviso reaparece al clicar Cuentas (handler instalado)", async (page) => {
      await open(
        page,
        home(`<nav aria-label="mainMenuContainer"><button id="c">Cuentas</button><a id="o" href="/oneweb/accounts" hidden>Mis cuentas</a></nav>
          <script>document.getElementById('c').addEventListener('click',()=>{
            document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(PROMO_DIALOG)});
            document.getElementById('o').hidden=false;});</script>`),
      );
      const ui = createSanUi(page);
      await ui.installPromoHandler();
      const r = await navigateToAccountsWith(ui, NOOP);
      await ui.removePromoHandler();
      assert.equal(r.route, "top");
    });
    await run("9) tarjeta clicable (cursor heredado): conserva la oferta y la X sin nombre", async (page) => {
      await open(
        page,
        home(`<div id="promo" style="position:fixed;inset:0;z-index:10"><div style="position:absolute;top:25%;left:25%;width:50%;height:50%;background:#fff;cursor:pointer" onclick="window.cardClicked=true">
          Seguro inventado <button onclick="window.accepted=true">Lo quiero</button>
          <button style="position:absolute;top:8px;right:8px;width:24px;height:24px" onclick="event.stopPropagation();document.getElementById('promo').remove()"><svg width="24" height="24"><path d="M0 0L24 24"/></svg></button></div></div>`),
      );
      const r = await dismissPromoWith(createSanUi(page), { log });
      assert.equal(r, "closed");
      assert.equal(await page.evaluate("window.accepted"), undefined);
      assert.equal(await page.evaluate("window.cardClicked"), undefined);
    });
    const REAL_ALERT = (hide: string) => `<main><div id="w" role="alertdialog" aria-label="Ventana modal" style="position:fixed;top:20%;left:20%;width:60%;height:60%;background:#fff;z-index:10">
      <button onclick="${hide}" style="position:absolute;top:8px;right:8px"><img alt="Cerrar" width="24" height="24" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></button>
      <a href="#" style="position:absolute;top:8px;left:8px">Lectura Voice over</a>
      <p>Oferta inventada</p><button onclick="window.accepted=true">Quiero la oferta</button></div></main>`;
    const HIDE_KEEP = `var w=document.getElementById('w');w.setAttribute('aria-hidden','true')`;
    await run("10) alertdialog «Ventana modal»: se cierra por rol y el contenedor aria-hidden no cuenta", async (page) => {
      await open(page, home(REAL_ALERT(HIDE_KEEP)));
      const ui = createSanUi(page);
      assert.equal(await ui.promoVisible(), true);
      assert.equal(await ui.clickPromoClose(), "clicked_role");
      assert.equal(await page.evaluate("window.accepted"), undefined);
      assert.equal(await page.evaluate("document.getElementById('w').offsetHeight > 0"), true);
      assert.equal(await ui.promoVisible(), false);
      assert.equal(await dismissPromoWith(createSanUi(page), { log, appearMs: 500 }), "none");
    });
    await run("11) alertdialog cerrado por el usuario: closed_by_user", async (page) => {
      await open(page, home(REAL_ALERT("window.noop=true")));
      const r = await dismissPromoWith(createSanUi(page), {
        log,
        hideMs: 500,
        waitHuman: async (_m, done) => {
          await page.evaluate(`document.getElementById('w').setAttribute('aria-hidden','true')`);
          assert.equal(await done(), true);
        },
      });
      assert.equal(r, "closed_by_user");
      assert.equal(await page.evaluate("window.accepted"), undefined);
    });
  } finally {
    await browser.close();
  }
}

void main();
