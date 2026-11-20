// Test manual OPCIONAL del adaptador Playwright del paginador de la CMR (no lo corre `pnpm test`).
// Requiere Chromium en `~/.bank-sync/ms-playwright` (`pnpm bank-sync:schedule install`). Correr con:
//   pnpm exec tsx scripts/bank-sync/providers/falabella/cmr-pager.playwright.ts
// Usa `page.setContent` con un shadow DOM local inventado: sin servidor ni red ni banco.
import "../../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readAllCmrPages, rewindCmrToFirstPage } from "./cmr-pager.ts";
import { createPlaywrightCmrPager } from "./site.ts";

const PAGES = [
  ["01/10/2026|COMPRA UNO INVENTADA|$1.000", "02/10/2026|COMPRA DOS INVENTADA|$2.000"],
  ["03/10/2026|COMPRA TRES INVENTADA|$3.000", "04/10/2026|COMPRA CUATRO INVENTADA|$4.000"],
  ["05/10/2026|COMPRA CINCO INVENTADA|$5.000"],
];

function html(stuck: boolean): string {
  return `<credit-card-movements id="h"></credit-card-movements><script>
const pages = ${JSON.stringify(PAGES)};
const root = document.getElementById("h").attachShadow({ mode: "open" });
root.innerHTML = '<app-invoiced-movements><app-movements-table>' +
  '<table><thead><tr><th>Fecha de compras</th><th>Descripción</th><th>Monto total</th></tr></thead><tbody></tbody></table>' +
  '<div class="d-flex"><button class="btn-pagination m-2"><img alt="boton atras"></button>' +
  '<span class="m-2">1</span>' +
  '<button class="btn-pagination m-2"><img alt="boton avanzar"></button></div>' +
  '</app-movements-table></app-invoiced-movements>';
const [prev, next] = root.querySelectorAll("button");
const span = root.querySelector("span.m-2");
const tbody = root.querySelector("tbody");
let cur = 0;
const render = () => {
  tbody.innerHTML = pages[cur].map((r) => "<tr>" + r.split("|").map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("");
  span.textContent = String(cur + 1);
  prev.disabled = cur === 0;
  next.disabled = cur === pages.length - 1;
};
render();
const go = (d) => { if (${stuck}) return; setTimeout(() => { cur += d; render(); }, 300); };
prev.addEventListener("click", () => go(-1));
next.addEventListener("click", () => go(1));
</script>`;
}

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    const deps = { beforeClick: async () => {}, changeTimeoutMs: 5_000, stableMs: 500 };

    const page = await browser.newPage();
    await page.setContent(html(false));
    const pager = createPlaywrightCmrPager(page, deps);
    const r = await readAllCmrPages(pager, { maxPages: 30 });
    assert.ok(r.ok, "recorrido");
    assert.equal(r.pages.length, 3);
    const back = await rewindCmrToFirstPage(pager, { maxPages: 30 });
    assert.ok(back.ok);
    assert.equal(back.clicks, 2);
    console.log("OK: recorre 3 páginas dentro del shadow DOM y vuelve a la 1 con 2 clics");

    const stuckPage = await browser.newPage();
    await stuckPage.setContent(html(true));
    const s = await readAllCmrPages(createPlaywrightCmrPager(stuckPage, { ...deps, changeTimeoutMs: 2_000 }), {
      maxPages: 30,
    });
    assert.ok(!s.ok);
    assert.equal(s.reason, "stuck");
    console.log("OK: detecta el atasco");
  } finally {
    await browser.close();
}
}

void main();
