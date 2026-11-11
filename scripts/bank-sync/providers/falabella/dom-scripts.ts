// Scripts que corren DENTRO de la página, como strings (IIFE) y no como funciones: tsx compila con
// `keepNames` y una función pasada a `page.evaluate(fn)` puede quedar con llamadas a `__name(...)`
// que no existen en el navegador. Sin funciones nombradas; solo arrows anónimas inline.
// Todos devuelven datos serializables a JSON.
import { FALABELLA } from "./selectors.ts";

const j = (v: unknown): string => JSON.stringify(v);

export const CC_PERIOD_OPTIONS = `(() => {
  const sel = document.querySelector(${j(FALABELLA.cc.periodSelectCss)});
  if (!sel) return null;
  return Array.from(sel.options).map((o) => ({ value: o.value, text: (o.textContent || "").trim() }));
})()`;

export const CC_TABLE_ROWS = `(() => {
  const t = document.querySelector(${j(FALABELLA.cc.tableCss)});
  if (!t) return null;
  return Array.from(t.rows).slice(1).map((r) =>
    Array.from(r.cells).map((c) => ({ text: c.textContent || "", sortvalue: c.getAttribute("sortvalue") })));
})()`;

export const CC_TABLE_HTML = `(() => {
  const t = document.querySelector(${j(FALABELLA.cc.tableCss)});
  return t ? t.outerHTML : "";
})()`;

export const PRODUCT_LINK_TEXTS = `(() =>
  Array.from(document.querySelectorAll("a"))
    .map((a) => (a.getAttribute("aria-label") || a.textContent || "").replace(/\\s+/g, " ").trim())
    .filter((t) => t.length > 0)
)()`;

export const CLICK_INICIO = `(() => {
  const a = document.querySelector(${j(FALABELLA.home.inicioCss)});
  if (a) a.click();
  return !!a;
})()`;

export const CMR_TABLES = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  return Array.from(root.querySelectorAll("table"))
    .filter((t) => t.offsetParent !== null)
    .map((t) => ({
      headers: Array.from(t.querySelectorAll("thead th")).map((h) => (h.textContent || "").trim()),
      rows: Array.from(t.querySelectorAll("tbody tr")).map((tr) =>
        Array.from(tr.cells).map((c) => c.textContent || "")),
    }));
})()`;

export const CMR_SELECTS = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  return Array.from(root.querySelectorAll(${j(FALABELLA.cmr.selectCss)})).map((s, index) => ({
    index,
    options: Array.from(s.options).map((o) => (o.textContent || "").trim()),
    selected: s.selectedIndex >= 0 ? (s.options[s.selectedIndex].textContent || "").trim() : "",
  }));
})()`;

export const CMR_HTML = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  return root ? root.innerHTML : "";
})()`;

export const BODY_TEXT = `(() => (document.body ? document.body.innerText : ""))()`;

// innerText vacío = encabezado oculto, así se excluyen los no visibles.
export const PAGE_SUMMARY = `(() => ({
  title: document.title || "",
  headings: Array.from(document.querySelectorAll("h1, h2, [role=heading]"))
    .map((el) => (el.innerText || "").replace(/\\s+/g, " ").trim())
    .filter((t) => t.length > 0)
    .slice(0, 20),
  text: document.body ? document.body.innerText : "",
}))()`;

export const OVERLAY_SUMMARY = `(() => {
  for (const css of ${j([FALABELLA.overlay.backdropCss, ...FALABELLA.overlay.hostCss])}) {
    const el = Array.from(document.querySelectorAll(css)).find((e) => e.getClientRects().length > 0);
    if (!el) continue;
    return {
      selector: css,
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      className: String(el.className || "").slice(0, 200),
      role: el.getAttribute("role") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      text: (el.innerText || "").slice(0, 4000),
      buttons: Array.from(el.querySelectorAll("button, [role=button], a")).slice(0, 10)
        .map((b) => (b.getAttribute("aria-label") || b.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80)),
    };
  }
  return null;
})()`;
