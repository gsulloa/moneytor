// Recorrido de la paginación de los estados de cuenta CMR (#137). Lógica pura sobre `CmrPager`;
// el adaptador de Playwright está en `site.ts`.
import type { CmrTableRaw } from "./parse.ts";
import { cmrPageFingerprint } from "./parse.ts";

export type CmrPagerState = {
  found: boolean;
  count: number;
  page: string;
  nextEnabled: boolean;
  prevEnabled: boolean;
};
export type CmrPageView = { state: CmrPagerState; tables: CmrTableRaw[] };

export interface CmrPager {
  /** Lectura actual (estado del paginador + tablas visibles); null si el DOM no se pudo leer. */
  read(): Promise<CmrPageView | null>;
  clickNext(): Promise<void>;
  clickPrev(): Promise<void>;
  /** Espera hasta que `accept(view)` sea verdadero y la lectura quede estable; null si no ocurre a tiempo. */
  waitFor(accept: (v: CmrPageView) => boolean): Promise<CmrPageView | null>;
}

export type CmrPagerFailure =
  | "unreadable"
  | "stuck"
  | "repeated_page"
  | "max_pages"
  | "not_first_page"
  | "ambiguous_pager"
  | "bad_page_number"
  | "rewind_failed";

type Failed = {
  ok: false;
  reason: CmrPagerFailure;
  pagesRead: number;
  lastPage: string;
  state: CmrPagerState | null;
};

export type CmrPagerResult = { ok: true; pages: CmrTableRaw[][]; pagerFound: boolean } | Failed;

const fail = (
  reason: CmrPagerFailure,
  pagesRead: number,
  lastPage: string,
  state: CmrPagerState | null,
): Failed => ({ ok: false, reason, pagesRead, lastPage, state });

function pageNumber(s: string): number | null {
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

export async function readAllCmrPages(
  pager: CmrPager,
  opts: { maxPages: number },
): Promise<CmrPagerResult> {
  const v = await pager.read();
  if (v === null) return fail("unreadable", 0, "", null);
  if (!v.state.found) return { ok: true, pages: [v.tables], pagerFound: false };
  if (v.state.count > 1) return fail("ambiguous_pager", 0, v.state.page, v.state);
  const n = pageNumber(v.state.page);
  if (n === null) return fail("bad_page_number", 0, v.state.page, v.state);
  if (n !== 1) return fail("not_first_page", 0, v.state.page, v.state);

  const pages: CmrTableRaw[][] = [v.tables];
  const seen = new Set<string>([cmrPageFingerprint(v.tables)]);
  let cur = v;
  while (cur.state.nextEnabled) {
    if (pages.length >= opts.maxPages) {
      return fail("max_pages", pages.length, cur.state.page, cur.state);
    }
    const curN = pageNumber(cur.state.page);
    if (curN === null) return fail("bad_page_number", pages.length, cur.state.page, cur.state);
    const expected = String(curN + 1);
    const prevFp = cmrPageFingerprint(cur.tables);
    await pager.clickNext();
    const next = await pager.waitFor(
      (x) =>
        x.state.found &&
        x.state.count === 1 &&
        x.state.page === expected &&
        cmrPageFingerprint(x.tables) !== prevFp,
    );
    if (next === null) return fail("stuck", pages.length, cur.state.page, cur.state);
    const fp = cmrPageFingerprint(next.tables);
    if (seen.has(fp)) return fail("repeated_page", pages.length, next.state.page, next.state);
    seen.add(fp);
    pages.push(next.tables);
    cur = next;
  }
  return { ok: true, pages, pagerFound: true };
}

export async function rewindCmrToFirstPage(
  pager: CmrPager,
  opts: { maxPages: number },
): Promise<{ ok: true; clicks: number } | Failed> {
  const v = await pager.read();
  if (v === null) return fail("unreadable", 0, "", null);
  if (!v.state.found) return { ok: true, clicks: 0 };
  if (v.state.count > 1) return fail("ambiguous_pager", 0, v.state.page, v.state);
  if (pageNumber(v.state.page) === null) return fail("bad_page_number", 0, v.state.page, v.state);

  let clicks = 0;
  let cur = v;
  for (;;) {
    const curN = pageNumber(cur.state.page);
    if (curN === null) return fail("bad_page_number", 0, cur.state.page, cur.state);
    if (curN === 1) break;
    if (!cur.state.prevEnabled || clicks >= opts.maxPages) {
      return fail("rewind_failed", 0, cur.state.page, cur.state);
    }
    const expected = String(curN - 1);
    const prevFp = cmrPageFingerprint(cur.tables);
    await pager.clickPrev();
    clicks++;
    const next = await pager.waitFor(
      (x) => x.state.found && x.state.page === expected && cmrPageFingerprint(x.tables) !== prevFp,
    );
    if (next === null) return fail("stuck", 0, cur.state.page, cur.state);
    cur = next;
  }
  if (cur.state.prevEnabled) return fail("rewind_failed", 0, cur.state.page, cur.state);
  return { ok: true, clicks };
}

export function cmrPagerReasonText(reason: CmrPagerFailure, maxPages = 30): string {
  switch (reason) {
    case "unreadable":
      return "no se pudo leer la tabla ni el paginador";
    case "stuck":
      return "la página no avanzó tras el clic (número o tabla sin cambios)";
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
    case "rewind_failed":
      return "no se pudo volver a la página 1";
  }
}
