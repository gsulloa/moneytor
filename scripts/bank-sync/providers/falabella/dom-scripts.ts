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

export const PRODUCT_LINK_TEXTS = `(() => {
  const out = [];
  const stack = [document];
  let roots = 0;
  while (stack.length > 0 && roots < 200) {
    const root = stack.shift();
    roots++;
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.tagName === "A") out.push(el);
      if (el.shadowRoot) stack.push(el.shadowRoot);
    }
  }
  return out
    .map((a) => (a.getAttribute("aria-label") || a.textContent || "").replace(/\\s+/g, " ").trim())
    .filter((t) => t.length > 0);
})()`;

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

// Estado del paginador de «Movimientos facturados» (solo lectura, #137).
export const CMR_PAGER = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  const imgs = Array.from(root.querySelectorAll(${j(FALABELLA.cmr.pagerNextImgCss)})).filter((img) => {
    const b = img.closest("button");
    return !!b && b.offsetParent !== null;
  });
  if (imgs.length === 0) return { found: false, count: 0, page: "", nextEnabled: false, prevEnabled: false };
  const next = imgs[0].closest("button");
  const bar = next.parentElement;
  const prevImg = bar ? bar.querySelector(${j(FALABELLA.cmr.pagerPrevImgCss)}) : null;
  const prev = prevImg ? prevImg.closest("button") : null;
  const span = bar ? bar.querySelector(${j(FALABELLA.cmr.pagerPageCss)}) : null;
  return {
    found: true,
    count: imgs.length,
    page: span ? (span.textContent || "").trim() : "",
    nextEnabled: !next.disabled,
    prevEnabled: !!prev && !prev.disabled,
  };
})()`;

// Texto visible de la sección «Movimientos facturados» (cabecera con fecha y monto facturado, #141).
export const CMR_INVOICED_TEXT = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  const s = root.querySelector(${j(FALABELLA.cmr.invoicedSectionCss)});
  return s ? (s.innerText || "").slice(0, ${j(FALABELLA.cmr.invoicedTextMax)}) : "";
})()`;

// Lectura atómica (una sola llamada a evaluate): paginador, tablas y cabecera (#141).
export const CMR_VIEW = `(() => ({ pager: ${CMR_PAGER}, tables: ${CMR_TABLES}, invoicedText: ${CMR_INVOICED_TEXT} }))()`;

// Diagnóstico de la CMR (solo lectura, #141): texto visible y HTML acotado de la sección.
export const CMR_DIAG = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  const section = root.querySelector(${j(FALABELLA.cmr.invoicedSectionCss)});
  const scope = section || root;
  const img = Array.from(scope.querySelectorAll(${j(FALABELLA.cmr.pagerNextImgCss)})).find((i) => {
    const b = i.closest("button");
    return !!b && b.getClientRects().length > 0;
  });
  const bar = img ? img.closest("button").parentElement : null;
  const modal = root.querySelector(${j(FALABELLA.cmr.modalCss)});
  return {
    sectionFound: !!section,
    pagerText: bar ? (bar.innerText || "").trim() : "",
    pagerHtml: bar ? bar.outerHTML : "",
    modalText: modal ? (modal.innerText || "").trim() : "",
    tablesText: Array.from(root.querySelectorAll("table")).filter((t) => t.getClientRects().length > 0).map((t) => t.innerText || "").join("\\n---\\n"),
    sectionText: section ? (section.innerText || "") : Array.from(root.children).filter((c) => !["STYLE", "SCRIPT", "LINK", "TEMPLATE"].includes(c.tagName)).map((c) => c.innerText || "").join("\\n").slice(0, 4000),
    html: section ? section.outerHTML : "",
  };
})()`;

export const CMR_SELECTS = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  if (!root) return null;
  return Array.from(root.querySelectorAll(${j(FALABELLA.cmr.selectCss)})).map((s, index) => ({
    index,
    options: Array.from(s.options).map((o) => (o.textContent || "").trim()),
    selected: s.selectedIndex >= 0 ? (s.options[s.selectedIndex].textContent || "").trim() : "",
    dateControl: s.getAttribute("formcontrolname") === ${j(FALABELLA.cmr.billingFormControl)},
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

// Calcula, para un elemento, si él o un descendiente (DOM o shadow root) es `position:fixed` y cubre
// una fracción grande del viewport, o marca aria-modal. Se repite inline en cada script (sin funciones).
export const OVERLAY_PROBE = `(() => {
  const min = ${j(FALABELLA.overlay.minCoverRatio)};
  const backdrop = ${j(FALABELLA.overlay.backdropCss)};
  const out = [];
  for (const css of ${j([FALABELLA.overlay.backdropCss, ...FALABELLA.overlay.hostCss])}) {
    const els = Array.from(document.querySelectorAll(css)).filter((e) => e.getClientRects().length > 0).slice(0, 3);
    for (const el of els) {
      const nodes = [el, ...Array.from(el.querySelectorAll("*")), ...(el.shadowRoot ? Array.from(el.shadowRoot.querySelectorAll("*")) : [])].slice(0, 300);
      const fixedCover = nodes.some((n) => {
        const cs = getComputedStyle(n);
        if (cs.position !== "fixed" || cs.visibility === "hidden" || cs.pointerEvents === "none") return false;
        const r = n.getBoundingClientRect();
        return r.width * r.height >= min * innerWidth * innerHeight;
      });
      const ariaModal = el.getAttribute("aria-modal") === "true" ||
        !!el.querySelector('[aria-modal="true"]') ||
        !!(el.shadowRoot && el.shadowRoot.querySelector('[aria-modal="true"]'));
      out.push({ selector: css, isBackdrop: css === backdrop, fixedCover, ariaModal });
    }
  }
  return out;
})()`;

export const OVERLAY_SUMMARY = `(() => {
  const min = ${j(FALABELLA.overlay.minCoverRatio)};
  for (const css of ${j([FALABELLA.overlay.backdropCss, ...FALABELLA.overlay.hostCss])}) {
    const el = Array.from(document.querySelectorAll(css)).find((e) => e.getClientRects().length > 0);
    if (!el) continue;
    const nodes = [el, ...Array.from(el.querySelectorAll("*")), ...(el.shadowRoot ? Array.from(el.shadowRoot.querySelectorAll("*")) : [])].slice(0, 300);
    const fixedCover = nodes.some((n) => {
      const cs = getComputedStyle(n);
      if (cs.position !== "fixed" || cs.visibility === "hidden" || cs.pointerEvents === "none") return false;
      const r = n.getBoundingClientRect();
      return r.width * r.height >= min * innerWidth * innerHeight;
    });
    const ariaModal = el.getAttribute("aria-modal") === "true" ||
      !!el.querySelector('[aria-modal="true"]') ||
      !!(el.shadowRoot && el.shadowRoot.querySelector('[aria-modal="true"]'));
    const closeSel = '[class*="close" i], [class*="cerrar" i], [aria-label*="cerrar" i], [aria-label*="close" i]';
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
      fixedCover,
      ariaModal,
      closeCandidates: Array.from(el.querySelectorAll(closeSel)).slice(0, 10)
        .map((c) => c.tagName.toLowerCase() + "." + String(c.className).slice(0, 60)),
    };
  }
  return null;
})()`;

export const CMR_STATE = `(() => {
  const host = document.querySelector(${j(FALABELLA.cmr.hostTag)});
  const root = host ? host.shadowRoot : null;
  return {
    host: !!host,
    shadow: !!root,
    lastLabel: !!(root && root.querySelector(${j(FALABELLA.cmr.lastMovementsInnerCss)})),
    invoicedLabel: !!(root && root.querySelector(${j(FALABELLA.cmr.invoicedInnerCss)})),
    tables: root ? Array.from(root.querySelectorAll("table")).filter((t) => t.offsetParent !== null).length : 0,
    text: root ? Array.from(root.children).filter((c) => !["STYLE", "SCRIPT", "LINK", "TEMPLATE"].includes(c.tagName)).map((c) => c.innerText || "").join("\\n").slice(0, 4000) : "",
  };
})()`;
