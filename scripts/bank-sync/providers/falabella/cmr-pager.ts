// Recorrido de la paginación de los estados de cuenta CMR (#137, #141). Lógica pura sobre `CmrPager`;
// el adaptador de Playwright está en `site.ts`.
import { normalizeDescription } from "../../core/text.ts";
import type { CmrInvoicedSummary, CmrTableRaw } from "./parse.ts";
import { cellText, cmrPageFingerprint, sameDmy } from "./parse.ts";
import { FALABELLA } from "./selectors.ts";

export type CmrPagerState = {
  found: boolean;
  count: number;
  page: string;
  nextEnabled: boolean;
  prevEnabled: boolean;
};
export type CmrPageView = { state: CmrPagerState; tables: CmrTableRaw[]; summary?: CmrInvoicedSummary | null };
export type CmrWaitResult = { view: CmrPageView | null; last: CmrPageView | null };

export interface CmrPager {
  /** Lectura atómica actual (paginador + tablas + cabecera); null si el DOM no se pudo leer. */
  read(): Promise<CmrPageView | null>;
  clickNext(): Promise<void>;
  /** Espera una lectura aceptada y estable (ver waitForStableCmrView). `last` = última lectura no nula vista. */
  waitFor(accept: (v: CmrPageView) => boolean, timeoutMs?: number): Promise<CmrWaitResult>;
}

export type CmrPagerFailure =
  | "unreadable"
  | "stuck"
  | "repeated_page"
  | "max_pages"
  | "not_first_page"
  | "ambiguous_pager"
  | "bad_page_number"
  | "statement_not_loaded";

export type CmrPagerFailed = {
  ok: false;
  reason: CmrPagerFailure;
  pagesRead: number;
  lastPage: string;
  /** Estado del paginador antes del clic. */
  state: CmrPagerState | null;
  /** Última lectura tras el clic / al agotar la espera. */
  observed: CmrPageView | null;
  /** Si se repitió el clic en esa página. */
  retriedClick: boolean;
};

export type CmrPagerResult =
  | { ok: true; pages: CmrTableRaw[][]; pagerFound: boolean; retriedClicks: number }
  | CmrPagerFailed;

const fail = (
  reason: CmrPagerFailure,
  pagesRead: number,
  lastPage: string,
  state: CmrPagerState | null,
  observed: CmrPageView | null = null,
  retriedClick = false,
): CmrPagerFailed => ({ ok: false, reason, pagesRead, lastPage, state, observed, retriedClick });

function pageNumber(s: string): number | null {
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** Filas facturadas con contenido (tablas «Fecha de compra…»); ignora filas con todas las celdas vacías. */
export function cmrPostedRowCount(tables: readonly CmrTableRaw[]): number {
  let n = 0;
  for (const t of tables) {
    const h0 = t.headers[0];
    if (h0 === undefined) continue;
    if (!normalizeDescription(h0).startsWith(FALABELLA.cmr.postedHeaderPrefix)) continue;
    for (const r of t.rows) if (r.some((c) => cellText(c) !== "")) n++;
  }
  return n;
}

/** Clave de estabilidad de una lectura. */
export function cmrViewKey(v: CmrPageView): string {
  return JSON.stringify([
    v.state.page,
    v.state.count,
    v.state.nextEnabled,
    v.state.prevEnabled,
    cmrPageFingerprint(v.tables),
    v.summary?.billingDate ?? null,
    v.summary?.billedMinor ?? null,
  ]);
}

/** true si no hay paginador visible o si hay uno solo y está en "1". false con null. */
export function isOnFirstCmrPage(v: CmrPageView | null): boolean {
  if (v === null) return false;
  if (!v.state.found) return true;
  return v.state.count === 1 && v.state.page === "1";
}

export function isRecoverableCmrFailure(r: CmrPagerFailure): boolean {
  switch (r) {
    case "stuck":
    case "repeated_page":
    case "not_first_page":
    case "unreadable":
    case "statement_not_loaded":
      return true;
    case "ambiguous_pager":
    case "bad_page_number":
    case "max_pages":
      return false;
  }
}

export async function waitForStableCmrView(o: {
  read: () => Promise<CmrPageView | null>;
  accept: (v: CmrPageView) => boolean;
  stableMs: number;
  timeoutMs: number;
  everyMs: number;
  minReads?: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): Promise<CmrWaitResult> {
  const minReads = o.minReads ?? 3;
  const end = o.now() + o.timeoutMs;
  let last: CmrPageView | null = null;
  let cand: { key: string; since: number; reads: number } | null = null;
  for (;;) {
    let v: CmrPageView | null;
    try {
      v = await o.read();
    } catch {
      v = null;
    }
    const t = o.now();
    if (v !== null) last = v;
    if (v !== null && o.accept(v)) {
      const k = cmrViewKey(v);
      if (cand === null || cand.key !== k) cand = { key: k, since: t, reads: 1 };
      else cand.reads++;
      if (t - cand.since >= o.stableMs && cand.reads >= minReads) return { view: v, last };
    } else {
      cand = null;
    }
    if (t >= end) return { view: null, last };
    await o.sleep(o.everyMs);
  }
}

export type CmrStuckKind = "no_effect" | "partial" | "other";

/** Qué se vio tras un clic en «avanzar» que no llegó a una página aceptada. */
export function classifyCmrStuck(
  cur: CmrPageView,
  last: CmrPageView | null,
  expected: string,
): CmrStuckKind {
  if (last === null) return "no_effect";
  const fpCur = cmrPageFingerprint(cur.tables);
  const fpLast = cmrPageFingerprint(last.tables);
  if (last.state.page === cur.state.page && fpLast === fpCur) return "no_effect";
  if (last.state.page === expected) return "partial";
  if (last.state.page === cur.state.page && fpLast !== fpCur) return "partial";
  return "other";
}

/** Predicado de página siguiente aceptada. */
export function acceptNextCmrPage(expected: string, prevFp: string): (v: CmrPageView) => boolean {
  return (v) =>
    v.state.found &&
    v.state.count === 1 &&
    v.state.page === expected &&
    cmrPageFingerprint(v.tables) !== prevFp &&
    cmrPostedRowCount(v.tables) > 0;
}

export async function readAllCmrPages(
  pager: CmrPager,
  first: CmrPageView,
  opts: { maxPages: number; retryTimeoutMs?: number },
): Promise<CmrPagerResult> {
  if (!first.state.found) {
    return { ok: true, pages: [first.tables], pagerFound: false, retriedClicks: 0 };
  }
  if (first.state.count > 1) return fail("ambiguous_pager", 0, first.state.page, first.state);
  const n = pageNumber(first.state.page);
  if (n === null) return fail("bad_page_number", 0, first.state.page, first.state);
  if (n !== 1) return fail("not_first_page", 0, first.state.page, first.state);

  const pages: CmrTableRaw[][] = [first.tables];
  const seen = new Set<string>([cmrPageFingerprint(first.tables)]);
  let retriedClicks = 0;
  let cur = first;
  while (cur.state.nextEnabled) {
    if (pages.length >= opts.maxPages) {
      return fail("max_pages", pages.length, cur.state.page, cur.state);
    }
    const curN = pageNumber(cur.state.page);
    if (curN === null) return fail("bad_page_number", pages.length, cur.state.page, cur.state);
    const expected = String(curN + 1);
    const prevFp = cmrPageFingerprint(cur.tables);
    const accept = acceptNextCmrPage(expected, prevFp);
    let retried = false;
    await pager.clickNext();
    let w = await pager.waitFor(accept);
    if (w.view === null) {
      const kind = classifyCmrStuck(cur, w.last, expected);
      if (kind === "other") {
        return fail("stuck", pages.length, cur.state.page, cur.state, w.last);
      }
      if (kind === "no_effect") {
        await pager.clickNext();
        retried = true;
        retriedClicks++;
      }
      w = await pager.waitFor(accept, opts.retryTimeoutMs);
      if (w.view === null) {
        return fail("stuck", pages.length, cur.state.page, cur.state, w.last, retried);
      }
    }
    const next = w.view;
    const fp = cmrPageFingerprint(next.tables);
    if (seen.has(fp)) {
      return fail("repeated_page", pages.length, next.state.page, next.state, next, retried);
    }
    seen.add(fp);
    pages.push(next.tables);
    cur = next;
  }
  return { ok: true, pages, pagerFound: true, retriedClicks };
}

export type CmrEmptyVerdict = { verdict: "has_rows" | "empty_ok" | "suspicious"; why: string };

const formatClp = (n: number): string => "$" + new Intl.NumberFormat("es-CL").format(n);

/** 0 filas es válido solo con evidencia de estado vacío (#141). */
export function cmrEmptyStatementVerdict(i: {
  postedRows: number;
  billing: string;
  summary: CmrInvoicedSummary | null | undefined;
}): CmrEmptyVerdict {
  if (i.postedRows > 0) return { verdict: "has_rows", why: "" };
  const s = i.summary ?? null;
  const match = sameDmy(s?.billingDate ?? null, i.billing);
  const billed = s?.billedMinor ?? null;
  if (match && billed !== null && billed <= 0) {
    return {
      verdict: "empty_ok",
      why: billed < 0 ? "monto facturado negativo en la cabecera" : "monto facturado $0 en la cabecera",
    };
  }
  if (s?.emptyMessage && !(match && (billed ?? 0) > 0)) {
    return { verdict: "empty_ok", why: "el banco muestra un aviso de estado sin movimientos" };
  }
  if (match && billed !== null && billed > 0) {
    return {
      verdict: "suspicious",
      why: `la cabecera muestra un monto facturado de ${formatClp(billed)}`,
    };
  }
  if (s?.billingDate) {
    return { verdict: "suspicious", why: `la cabecera muestra otra fecha (${s.billingDate})` };
  }
  return {
    verdict: "suspicious",
    why: "no se encontró el monto facturado ni un aviso de estado vacío",
  };
}

/** Sin paginador pero con una página completa de filas: el paginador aún no cargó (o faltan páginas). */
export function cmrPagerMissingForFullPage(v: CmrPageView): boolean {
  return !v.state.found && cmrPostedRowCount(v.tables) >= FALABELLA.cmr.pageSize;
}

/** La vista corresponde al estado de cuenta pedido y ya cargó. `preFp`: huella antes de cambiar el select. */
export function cmrStatementReady(v: CmrPageView, billing: string, preFp: string | null): boolean {
  return (
    isOnFirstCmrPage(v) &&
    !cmrPagerMissingForFullPage(v) &&
    (preFp === null || cmrPageFingerprint(v.tables) !== preFp) &&
    cmrEmptyStatementVerdict({ postedRows: cmrPostedRowCount(v.tables), billing, summary: v.summary })
      .verdict !== "suspicious"
  );
}

/** Al agotar la carga: acepta la última vista solo si es un vacío probado con la cabecera de ESA fecha. */
export function cmrStatementTimeoutAccept(last: CmrPageView | null, billing: string): boolean {
  return (
    last !== null &&
    isOnFirstCmrPage(last) &&
    cmrPostedRowCount(last.tables) === 0 &&
    sameDmy(last.summary?.billingDate ?? null, billing) &&
    cmrEmptyStatementVerdict({ postedRows: 0, billing, summary: last.summary }).verdict === "empty_ok"
  );
}

/** Páginas intermedias con != pageSize filas facturadas (la última puede tener 1..pageSize). */
export function cmrPageSizeWarnings(pages: readonly CmrTableRaw[][], pageSize: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < pages.length - 1; i++) {
    const n = cmrPostedRowCount(pages[i]);
    if (n !== pageSize) out.push(`la página ${i + 1} trae ${n} fila(s) y se esperaban ${pageSize}`);
  }
  return out;
}

export function cmrPagerReasonText(reason: CmrPagerFailure, maxPages = 30): string {
  switch (reason) {
    case "unreadable":
      return "no se pudo leer la tabla ni el paginador";
    case "stuck":
      return "la página no avanzó tras el clic (ni tras esperar o repetir el clic una vez)";
    case "repeated_page":
      return "el banco mostró una página ya leída";
    case "max_pages":
      return `se alcanzó el tope de ${maxPages} páginas y el botón avanzar sigue habilitado`;
    case "not_first_page":
      return "la lectura no empezó en la página 1";
    case "ambiguous_pager":
      return "hay más de un paginador visible";
    case "bad_page_number":
      return "el número de página no es legible";
    case "statement_not_loaded":
      return "el estado de cuenta no terminó de cargar (tabla vacía o igual a la anterior tras elegir la fecha, o filas sin paginador)";
  }
}

export type CmrDiagRead = {
  sectionFound: boolean;
  pagerText: string;
  pagerHtml: string;
  modalText: string;
  tablesText: string;
  sectionText: string;
  html: string;
};

/** page.txt del diagnóstico de la CMR: bloques con título. */
export function cmrDiagText(d: CmrDiagRead | null, responses: readonly string[]): string {
  const block = (title: string, body: string): string => `== ${title} ==\n${body.trim() === "" ? "(vacío)" : body}\n`;
  const resp = block("Respuestas /movement-cc/ recientes", responses.join("\n"));
  if (d === null) return "No se pudo leer la CMR (sin shadow root).\n" + resp;
  return [
    block("Paginador (texto)", d.pagerText),
    block("Paginador (HTML)", d.pagerHtml),
    block("Aviso del banco (app-modal-message)", d.modalText),
    block("Tablas visibles", d.tablesText),
    resp,
    block("Sección «Movimientos facturados» (texto)", d.sectionText),
  ].join("\n");
}
