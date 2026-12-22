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
import { createSanLoginUi } from "./login-ui.ts";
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

/** Formulario de login inventado con combobox propio (no <select>); `popup` es el desplegable. */
const LOGIN_FORM = (popup: string, label = "NIF") => `<main><h1>Bienvenido a Santander</h1>
  <p>Tipo y número de documento</p>
  <div id="cb" role="combobox" tabindex="0" aria-label="Documento seleccionado ${label}" aria-expanded="false"
    onclick="window.opened=(window.opened||0)+1;document.getElementById('pop').hidden=false"><p>${label}</p></div>
  ${popup}
  <input type="text" aria-label="Número de documento"><span>Clave de acceso</span><input type="password" aria-label="Clave de acceso">
  <label><input type="checkbox" onclick="window.remember=true"> Recordar usuario</label>
  <a href="#" onclick="window.forgot=true">Olvidé mis credenciales</a>
  <button>Acceso</button><button onclick="window.newAlta=true">Inicia nueva alta</button></main>
  <script>for (const el of document.querySelectorAll('[data-pick]')) el.addEventListener('click', () => {
    const v = el.getAttribute('data-pick'); const cb = document.getElementById('cb');
    cb.setAttribute('aria-label', 'Documento seleccionado ' + v); cb.firstElementChild.textContent = v;
    document.getElementById('pop').hidden = true; window.picked = v; });</script>`;
const POPUP_ROLES = `<div id="pop" role="listbox" hidden><div role="option" data-pick="NIF">NIF</div>
  <div role="option" data-pick="NIE">NIE</div><div role="option" data-pick="Pasaporte">Pasaporte</div></div>`;
const POPUP_LI = `<ul id="pop" hidden><li data-pick="NIF">NIF</li><li data-pick="NIE">NIE</li><li data-pick="Pasaporte">Pasaporte</li></ul>`;

/** Popup sin rol ni ARIA (aria-hidden) bajo el combobox, más un «NIE» en el pie fuera de la zona. */
const POPUP_HIDDEN = `<div id="pop" aria-hidden="true" hidden style="position:absolute;width:250px;height:250px;background:#fff">
  <div data-pick="NIF">NIF</div><div data-pick="CIF">CIF</div><div data-pick="NIE">NIE</div>
  <div data-pick="Pasaporte">Pasaporte</div><div data-pick="Usuario">Usuario</div></div>
  <div style="height:900px"></div><footer><span onclick="window.footerNie=true">NIE</span></footer>`;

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
    for (const [name, popup] of [
      ["listbox/option", POPUP_ROLES],
      ["ul/li sin role", POPUP_LI],
    ] as const) {
      await run(`12) login: combobox propio con popup ${name}`, async (page) => {
        await open(page, home(LOGIN_FORM(popup)));
        const ui = createSanLoginUi(page);
        assert.deepEqual(await ui.findForm(3_000), { docType: true, document: true, password: true, submit: true });
        assert.equal(await ui.selectedDocType(), "NIF");
        // ya muestra el tipo pedido: no se abre
        assert.equal(await ui.selectDocType("NIF", 5_000), true);
        assert.equal(await page.evaluate("window.opened"), undefined);
        assert.equal(await ui.selectDocType("NIE", 5_000), true);
        assert.equal(await page.evaluate("window.picked"), "NIE");
        assert.equal(await ui.selectedDocType(), "NIE");
        for (const k of ["newAlta", "forgot", "remember"]) assert.equal(await page.evaluate(`window.${k}`), undefined);
      });
    }
    await run("12b) login: popup aria-hidden sin roles, solo texto visible bajo el combobox", async (page) => {
      await open(page, home(LOGIN_FORM(POPUP_HIDDEN)));
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectDocType("NIE", 5_000), true);
      assert.equal(await page.evaluate("window.picked"), "NIE");
      assert.equal(await ui.selectedDocType(), "NIE");
      assert.equal(await page.evaluate("window.footerNie"), undefined);
      for (const k of ["newAlta", "forgot", "remember"]) assert.equal(await page.evaluate(`window.${k}`), undefined);
    });
    await run("12c) login: texto solo fuera de la zona no se clica", async (page) => {
      await open(
        page,
        home(LOGIN_FORM(`<div style="height:900px"></div><footer><span onclick="window.footerNie=true">NIE</span></footer>`)),
      );
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectDocType("NIE", 3_000), false);
      assert.equal(await page.evaluate("window.footerNie"), undefined);
      const html = (await ui.popupHtml?.()) ?? "";
      assert.ok(!html.includes("NIE"));
    });
    const HIDDEN_OPTS = (style: string) =>
      `<div id="pop" ${style}><p>NIF</p><p>CIF</p><p>NIE</p><p>Pasaporte</p><p>Usuario</p></div>`;
    const COMBO = (attrs: string, inner: string) => `<main><p>Tipo y número de documento</p>
      <div id="cb" role="combobox" tabindex="0" ${attrs} onclick="window.opened=(window.opened||0)+1"><p>NIE</p>${inner}</div>
      <input type="text" aria-label="Número de documento"><input type="password" aria-label="Clave de acceso"><button>Acceso</button></main>`;
    for (const [name, style] of [
      ["display:none", 'style="display:none"'],
      ["aria-hidden", 'aria-hidden="true" style="display:none"'],
    ] as const) {
      await run(`12d) login: NIE preseleccionado con popup oculto (${name}) dentro del combobox, sin abrirlo`, async (page) => {
        await open(page, home(COMBO('aria-label="Documento seleccionado NIE"', HIDDEN_OPTS(style))));
        const ui = createSanLoginUi(page);
        assert.equal(await ui.selectedDocType(), "NIE");
        assert.equal(ui.docTypeSource?.(), "aria-children");
        assert.equal(await ui.selectDocType("NIE", 5_000), true);
        assert.equal(await page.evaluate("window.opened"), undefined);
      });
    }
    await run("12e) login: sin sufijo en el nombre, respaldo por texto visible (innerText) y no por textContent", async (page) => {
      await open(page, home(COMBO('aria-label="Tipo de documento"', HIDDEN_OPTS('style="display:none"'))));
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectedDocType(), "NIE");
      assert.equal(ui.docTypeSource?.(), "aria-children");
      assert.equal(await ui.selectDocType("NIE", 5_000), true);
      assert.equal(await page.evaluate("window.opened"), undefined);
    });
    await run("12f) login: si el valor visible nombra varias opciones, no se verifica", async (page) => {
      await open(page, home(COMBO('aria-label="Tipo de documento"', "").replace("<p>NIE</p>", "<p>NIF NIE CIF Pasaporte</p>")));
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectedDocType(), null);
    });
    await run("12g) login: aria-label fijo desactualizado (NIF), el valor visible cambia a NIE al elegir", async (page) => {
      await open(
        page,
        home(`<main><p>Tipo y número de documento</p>
        <div id="cb" role="combobox" tabindex="0" aria-label="Documento seleccionado NIF" aria-expanded="false"
          onclick="document.getElementById('pop').hidden=false"><p>NIF</p></div>
        <div id="pop" role="listbox" hidden><div role="option" data-pick="NIF">NIF</div>
          <div role="option" data-pick="NIE">NIE</div><div role="option" data-pick="Pasaporte">Pasaporte</div></div>
        <input type="text" aria-label="Número de documento"><input type="password" aria-label="Clave de acceso"><button>Acceso</button></main>
        <script>for (const el of document.querySelectorAll('[data-pick]')) el.addEventListener('click', () => {
          const v = el.getAttribute('data-pick'); document.getElementById('cb').firstElementChild.textContent = v;
          document.getElementById('pop').hidden = true; window.picked = v; });</script>`),
      );
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectDocType("NIE", 5_000), true);
      assert.equal(await page.evaluate("window.picked"), "NIE");
      assert.equal(await ui.selectedDocType(), "NIE");
      assert.equal(ui.docTypeSource?.(), "aria-children");
      assert.equal(ui.docTypeAriaName?.(), "NIF");
    });
    for (const [name, stale] of [
      ["aria-hidden visible por CSS", `<span aria-hidden="true">NIF</span>`],
      [
        "sr-only con clip 1px y aria-hidden",
        `<span class="sr-only" aria-hidden="true" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">NIF</span>`,
      ],
    ] as const) {
      await run(`12h) login: nombre y nodo ${name} dicen NIF, el hijo ARIA dice NIE`, async (page) => {
        await open(
          page,
          home(`<main><p>Tipo y número de documento</p>
          <div id="cb" role="combobox" tabindex="0" aria-label="Documento seleccionado NIF" aria-expanded="false"
            onclick="document.getElementById('pop').hidden=false">${stale}<p>NIF</p></div>
          <div id="pop" role="listbox" hidden><div role="option" data-pick="NIF">NIF</div>
            <div role="option" data-pick="NIE">NIE</div><div role="option" data-pick="Pasaporte">Pasaporte</div></div>
          <input type="text" aria-label="Número de documento"><input type="password" aria-label="Clave de acceso"><button>Acceso</button></main>
          <script>for (const el of document.querySelectorAll('[data-pick]')) el.addEventListener('click', () => {
            const v = el.getAttribute('data-pick'); document.querySelector('#cb > p').textContent = v;
            document.getElementById('pop').hidden = true; window.picked = v; });</script>`),
        );
        const ui = createSanLoginUi(page);
        assert.equal(await ui.selectDocType("NIE", 5_000), true);
        assert.equal(await page.evaluate("window.picked"), "NIE");
        assert.equal(await ui.selectedDocType(), "NIE");
        assert.equal(ui.docTypeSource?.(), "aria-children");
        assert.equal(ui.docTypeAriaName?.(), "NIF");
        const html = (await ui.comboHtml?.()) ?? "";
        assert.ok(html.includes("combobox") && !html.includes("<script"));
      });
    }
    await run("12i) login: sin hijos ARIA, el texto renderizado ignora aria-hidden y sr-only", async (page) => {
      await open(
        page,
        home(`<main><div id="cb" role="combobox" tabindex="0" aria-label="Documento seleccionado NIF">
          <span aria-hidden="true">NIF</span><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">CIF</span>
          <div style="width:80px;height:20px"><i style="display:inline-block;width:60px;height:16px">NIE</i></div></div>
          <input type="text" aria-label="Número de documento"><input type="password" aria-label="Clave de acceso"><button>Acceso</button></main>`),
      );
      const ui = createSanLoginUi(page);
      const got = await ui.selectedDocType();
      assert.ok(got === "NIE" || got === "NIF", String(got));
      if (got === "NIE") assert.equal(ui.docTypeRenderedText?.(), "NIE");
    });
    await run("14) aviso que entra con animación: se reintenta y se cierra por rol sin tocar la oferta", async (page) => {
      await open(
        page,
        home(`<main><div id="w" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10"></div></main>
        <script>setTimeout(() => {
          document.getElementById('w').innerHTML = '<div role="alertdialog" aria-label="Ventana modal" style="position:fixed;top:20%;left:20%;width:60%;height:60%;background:#fff;opacity:0;transition:opacity 600ms">'
            + '<button id="x" onclick="document.getElementById(\\'w\\').remove()" style="position:absolute;top:8px;right:8px"><img alt="Cerrar" width="24" height="24" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></button>'
            + '<p>Oferta inventada</p><button onclick="window.accepted=true">Quiero la oferta</button></div>';
          requestAnimationFrame(() => requestAnimationFrame(() => { document.querySelector('[role=alertdialog]').style.opacity = 1; }));
        }, 1500);</script>`),
      );
      const r = await dismissPromoWith(createSanUi(page), { log });
      assert.equal(r, "closed");
      assert.equal(await page.evaluate("window.accepted"), undefined);
    });
    await run("13) login: sin opciones válidas devuelve false sin clics fuera del popup", async (page) => {
      await open(page, home(LOGIN_FORM(`<ul id="pop" hidden><li data-pick="NIF">NIF</li></ul>`)));
      const ui = createSanLoginUi(page);
      assert.equal(await ui.selectDocType("Pasaporte", 3_000), false);
      assert.equal(await page.evaluate("window.newAlta"), undefined);
      assert.equal(await page.evaluate("window.forgot"), undefined);
    });
  } finally {
    await browser.close();
  }
}

void main();
