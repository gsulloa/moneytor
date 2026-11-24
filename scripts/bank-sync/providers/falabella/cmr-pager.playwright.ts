// Test manual OPCIONAL del adaptador Playwright del paginador de la CMR (no lo corre `pnpm test`).
// Requiere Chromium en `~/.bank-sync/ms-playwright` (`pnpm bank-sync:schedule install`). Correr con:
//   pnpm exec tsx scripts/bank-sync/providers/falabella/cmr-pager.playwright.ts
// Usa `page.setContent` con un shadow DOM local inventado: sin servidor ni red ni banco.
import "../../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readAllCmrPages } from "./cmr-pager.ts";
import { createPlaywrightCmrPager } from "./site.ts";

const PAGES = [
  ["01/10/2026|COMPRA UNO INVENTADA|$1.000", "02/10/2026|COMPRA DOS INVENTADA|$2.000"],
  ["03/10/2026|COMPRA TRES INVENTADA|$3.000", "04/10/2026|COMPRA CUATRO INVENTADA|$4.000"],
  ["05/10/2026|COMPRA CINCO INVENTADA|$5.000"],
];

function html(mode: "ok" | "stuck" | "dropFirstClick"): string {
  return `<credit-card-movements id="h"></credit-card-movements><script>
const pages = ${JSON.stringify(PAGES)};
const root = document.getElementById("h").attachShadow({ mode: "open" });
root.innerHTML = '<app-invoiced-movements><app-movements-table>' +
  '<div>Fecha de facturación</div><div>19/10/2026</div><div>Monto facturado</div><div>$15.000</div>' +
  '<app-modal-message></app-modal-message>' +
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
let dropped = false;
const go = (d) => { if ("${mode}" === "stuck") return; if ("${mode}" === "dropFirstClick" && !dropped) { dropped = true; return; } setTimeout(() => { cur += d; render(); }, 300); };
prev.addEventListener("click", () => go(-1));
next.addEventListener("click", () => go(1));
</script>`;
}

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    const deps = { beforeClick: async () => {}, changeTimeoutMs: 5_000, stableMs: 500, everyMs: 100 };

    const page = await browser.newPage();
    await page.setContent(html("ok"));
    const pager = createPlaywrightCmrPager(page, deps);
    const first = await pager.read();
    assert.ok(first);
    assert.equal(first.summary?.billingDate, "19/10/2026");
    const r = await readAllCmrPages(pager, first, { maxPages: 30 });
    assert.ok(r.ok, "recorrido");
    assert.equal(r.pages.length, 3);
    console.log("OK: recorre 3 páginas dentro del shadow DOM y lee la cabecera");

    const dropPage = await browser.newPage();
    await dropPage.setContent(html("dropFirstClick"));
    const dp = createPlaywrightCmrPager(dropPage, deps);
    const dFirst = await dp.read();
    assert.ok(dFirst);
    const d = await readAllCmrPages(dp, dFirst, { maxPages: 30, retryTimeoutMs: 5_000 });
    assert.ok(d.ok, "reintento de clic");
    assert.equal(d.retriedClicks, 1);
    console.log("OK: repite el clic cuando el primero no tuvo efecto");

    const stuckPage = await browser.newPage();
    await stuckPage.setContent(html("stuck"));
    const sp = createPlaywrightCmrPager(stuckPage, { ...deps, changeTimeoutMs: 2_000 });
    const sFirst = await sp.read();
    assert.ok(sFirst);
    const s = await readAllCmrPages(sp, sFirst, { maxPages: 30, retryTimeoutMs: 2_000 });
    assert.ok(!s.ok);
    assert.equal(s.reason, "stuck");
    assert.equal(s.retriedClick, true);
    console.log("OK: detecta el atasco");
  } finally {
    await browser.close();
}
}

void main();
