// Test manual OPCIONAL del adaptador Playwright del overlay (no lo corre `pnpm test`).
// Requiere Chromium en `~/.bank-sync/ms-playwright` (`pnpm bank-sync:schedule install`). Correr con:
//   pnpm exec tsx scripts/bank-sync/providers/falabella/overlay.playwright.ts
// Usa `page.setContent`: sin servidor ni red.
import "../../core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import type { Logger } from "../../core/provider.ts";
import { createOverlayPage, dismissOverlaysWith } from "./overlay.ts";

type Variant = {
  name: string;
  script: string;
  expect: "dismissed" | "still_visible" | "none";
  html?: string;
};

const HIDE = `document.querySelector('app-marketing').style.display='none';document.getElementById('background-shadow').classList.remove('visible');`;

const VARIANTS: Variant[] = [
  {
    name: "a) botón Cerrar",
    expect: "dismissed",
    script: `document.getElementById('x').addEventListener('click',()=>{${HIDE}});`,
  },
  {
    name: "b) clic en el backdrop",
    expect: "dismissed",
    script: `document.getElementById('x').remove();document.getElementById('background-shadow').addEventListener('click',()=>{${HIDE}});`,
  },
  {
    name: "c) solo Escape",
    expect: "dismissed",
    script: `document.getElementById('x').remove();document.addEventListener('keydown',(e)=>{if(e.key==='Escape'){${HIDE}}});`,
  },
  {
    name: "d) nunca se cierra",
    expect: "still_visible",
    script: `document.getElementById('x').remove();`,
  },
  {
    name: "e) sección inline sin backdrop (MIS OFERTAS)",
    expect: "none",
    html: `<!doctype html><html><body>
<button class="btn-show-more">Mostrar otros productos</button>
<app-marketing><h2>MIS OFERTAS</h2><a aria-label="Oferta inventada" href="#">Oferta inventada</a></app-marketing>
</body></html>`,
    script: "",
  },
];

const HTML = `<!doctype html><html><body>
<button class="btn-show-more">Mostrar otros productos</button>
<app-marketing>
  <div id="background-shadow" class="backdrop visible" style="position:fixed;inset:0;z-index:10"></div>
  <div class="modal" style="position:fixed;top:100px;left:100px;width:300px;height:200px;z-index:11;background:#fff">
    Promo <button id="x" aria-label="Cerrar">x</button>
  </div>
</app-marketing>
</body></html>`;

async function main(): Promise<void> {
  const log: Logger = {
    info: () => undefined,
    warn: (m) => console.log(`  warn: ${m}`),
    error: console.error,
    debug: () => undefined,
  };
  const browser = await chromium.launch();
  try {
    for (const v of VARIANTS) {
      try {
        const page = await browser.newPage();
        await page.setContent(v.html ?? HTML);
        await page.evaluate(v.script);
        const r = await dismissOverlaysWith(createOverlayPage(page), { log });
        assert.equal(r.status, v.expect, `${v.name}: ${JSON.stringify(r)}`);
        const more = page.getByRole("button", { name: /Mostrar otros productos/i });
        if (v.expect !== "still_visible") {
          await more.click({ timeout: 2_000 });
        } else {
          await assert.rejects(() => more.click({ timeout: 1_000 }));
        }
        console.log(`OK ${v.name}`);
        await page.close();
      } catch (e) {
        console.error(`FALLA ${v.name}:`, e);
        process.exitCode = 1;
      }
    }
  } finally {
    await browser.close();
  }
}

void main();
