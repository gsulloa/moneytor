// Test manual OPCIONAL de los scripts DOM `PRODUCT_LINK_TEXTS` y `CMR_SELECTS` (no lo corre `pnpm test`).
// Requiere Chromium en `~/.bank-sync/ms-playwright`. Correr con:
//   pnpm exec tsx scripts/bank-sync/providers/falabella/dom-scripts.playwright.ts
// Usa `page.setContent` con HTML inventado: sin servidor ni red ni banco.
import "../../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { pickBillingSelect, waitForBillingOptions } from "./cmr-billing.ts";
import type { CmrSelectRead } from "./cmr-billing.ts";
import { CMR_DIAG, CMR_SELECTS, CMR_STATE, PRODUCT_LINK_TEXTS } from "./dom-scripts.ts";

const PRODUCTS_HTML = `<a href="#">Cuenta Corriente 1234567</a><mis-productos-inventado id="h"></mis-productos-inventado>
<script>
document.getElementById("h").attachShadow({ mode: "open" }).innerHTML = '<a aria-label="CMR Inventada 1234">x</a>';
</script>`;

const CMR_HTML = `<credit-card-movements id="h"></credit-card-movements><script>
const root = document.getElementById("h").attachShadow({ mode: "open" });
root.innerHTML = '<select class="select-movements"><option>Seleccione</option></select>' +
  '<select class="select-movements" formcontrolname="dateOnChange"><option>19/11/2026</option></select>';
const sel = root.querySelectorAll("select")[1];
setTimeout(() => {
  for (let m = 10; m >= 0; m--) {
    const o = document.createElement("option");
    o.textContent = "19/" + String(m === 0 ? 12 : m).padStart(2, "0") + "/" + (m === 0 ? 2025 : 2026);
    sel.appendChild(o);
  }
}, 2000);
</script>`;

const CMR_STATE_HTML = `<credit-card-movements id="h"></credit-card-movements><script>
const root = document.getElementById("h").attachShadow({ mode: "open" });
root.innerHTML = '<style>.x{color:red}</style><app-invoiced-movements><div>Hola CMR</div>' +
  '<div><button class="btn-pagination"><img alt="boton atras"></button><span class="m-2">3</span>' +
  '<button class="btn-pagination"><img alt="boton avanzar"></button></div></app-invoiced-movements>' +
  '<app-modal-message>Aviso inventado</app-modal-message>';
</script>`;

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    const p1 = await browser.newPage();
    await p1.setContent(PRODUCTS_HTML);
    const texts = (await p1.evaluate(PRODUCT_LINK_TEXTS)) as string[];
    assert.deepEqual(texts, ["Cuenta Corriente 1234567", "CMR Inventada 1234"]);
    console.log("OK: PRODUCT_LINK_TEXTS perfora shadow DOM con el documento primero");

    const p2 = await browser.newPage();
    await p2.setContent(CMR_HTML);
    const r = await waitForBillingOptions({
      read: async () => pickBillingSelect((await p2.evaluate(CMR_SELECTS)) as CmrSelectRead[]),
      minOptions: 2,
      stableMs: 1_500,
      timeoutMs: 15_000,
      everyMs: 500,
      sleep: (ms) => p2.waitForTimeout(ms),
      now: () => Date.now(),
    });
    assert.equal(r.select?.dates.length, 12);
    assert.equal(r.select?.specific, true);
    assert.equal(r.select?.index, 1);
    console.log("OK: espera las 12 fechas que llegan tarde y elige el select dateOnChange");

    const p3 = await browser.newPage();
    await p3.setContent(CMR_STATE_HTML);
    const st = (await p3.evaluate(CMR_STATE)) as { text: string };
    assert.ok(!st.text.includes("color:red"));
    assert.ok(st.text.includes("Hola CMR"));
    const dg = (await p3.evaluate(CMR_DIAG)) as { pagerText: string; modalText: string };
    assert.ok(dg.pagerText.includes("3"));
    assert.ok(dg.modalText.includes("Aviso inventado"));
    console.log("OK: CMR_STATE sin CSS y CMR_DIAG lee paginador y modal");
  } finally {
    await browser.close();
  }
}

void main();
