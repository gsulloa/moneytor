import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyCmrStuck,
  cmrDiagText,
  cmrEmptyStatementVerdict,
  cmrPageSizeWarnings,
  cmrPostedRowCount,
  cmrStatementReady,
  cmrStatementTimeoutAccept,
  isOnFirstCmrPage,
  isRecoverableCmrFailure,
  readAllCmrPages,
  waitForStableCmrView,
} from "./cmr-pager.ts";
import type { CmrPagerFailure } from "./cmr-pager.ts";
import type { CmrPageView, CmrPager, CmrPagerState } from "./cmr-pager.ts";
import { extractCmrPagerPages, readFixture } from "./html-fixture.ts";
import { classifyCmrTables, cmrPageFingerprint, mergeCmrPages, normalizeCmrRows } from "./parse.ts";
import type { CmrTableRaw } from "./parse.ts";

const HEADERS = ["Fecha de compras", "Descripción", "Persona", "Monto total", "Cuotas", "Cuota a pagar"];
const table = (rows: string[][]): CmrTableRaw => ({ headers: HEADERS, rows });
const row = (n: number): string[] => [`0${(n % 9) + 1}/10/2026`, `COMPRA INVENTADA ${n}`, "Titular", `$${n}.000`, "01/01", `$${n}.000`];
const state = (page: string, over: Partial<CmrPagerState> = {}): CmrPagerState => ({
  found: true,
  count: 1,
  page,
  nextEnabled: true,
  prevEnabled: page !== "1",
  ...over,
});

function fakePager(
  pages: CmrPageView[],
  opts: { stuck?: boolean; start?: number; ignoreClicks?: number[]; lag?: Map<number, CmrPageView> } = {},
) {
  let i = opts.start ?? 0;
  let pendingLag: CmrPageView | null = null;
  const counts = { next: 0 };
  const view = (): CmrPageView => {
    if (pendingLag) {
      const l = pendingLag;
      pendingLag = null;
      return l;
    }
    return pages[i];
  };
  const pager: CmrPager = {
    read: async () => pages[i],
    clickNext: async () => {
      counts.next++;
      if (opts.stuck || opts.ignoreClicks?.includes(counts.next)) return;
      i = Math.min(i + 1, pages.length - 1);
      pendingLag = opts.lag?.get(i) ?? null;
    },
    waitFor: async (accept) => {
      const v = view();
      return { view: accept(v) ? v : null, last: v };
    },
  };
  return { pager, counts };
}

const fixturePages = () => extractCmrPagerPages(readFixture("cmr-facturado-paginado.html"));
const OPTS = { maxPages: 30 };
const run = async (pager: CmrPager) => readAllCmrPages(pager, (await pager.read())!, OPTS);

test("recorre las 3 páginas de la fixture", async () => {
  const { pager, counts } = fakePager(fixturePages());
  const r = await run(pager);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 3);
  assert.deepEqual(r.pages.map((p) => p.flatMap((t) => t.rows).length), [4, 4, 3]);
  assert.equal(counts.next, 2);
  assert.equal(r.pagerFound, true);
});

test("sin paginador: una sola página y ningún clic", async () => {
  const v: CmrPageView = {
    state: { found: false, count: 0, page: "", nextEnabled: false, prevEnabled: false },
    tables: [table([row(1)])],
  };
  const { pager, counts } = fakePager([v]);
  const r = await run(pager);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 1);
  assert.equal(r.pagerFound, false);
  assert.equal(counts.next, 0);
});

test("una página con «avanzar» deshabilitado: 1 página, 0 clics", async () => {
  const { pager, counts } = fakePager([
    { state: state("1", { nextEnabled: false }), tables: [table([row(1)])] },
  ]);
  const r = await run(pager);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 1);
  assert.equal(counts.next, 0);
});

test("atascado: el clic no cambia nada", async () => {
  const { pager } = fakePager(fixturePages(), { stuck: true });
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
  assert.equal(r.pagesRead, 1);
});

test("el número avanza pero la tabla es igual: stuck", async () => {
  const t = [table([row(1), row(2)])];
  const { pager } = fakePager([
    { state: state("1"), tables: t },
    { state: state("2"), tables: t },
  ]);
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
});

test("página repetida: la 3 es idéntica a la 1", async () => {
  const p = fixturePages();
  const { pager } = fakePager([p[0], p[1], { state: state("3"), tables: p[0].tables }]);
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "repeated_page");
  assert.equal(r.pagesRead, 2);
});

test("tope de páginas con un paginador infinito", async () => {
  const pages = Array.from({ length: 100 }, (_, n) => ({
    state: state(String(n + 1)),
    tables: [table([row(n + 1)])],
  }));
  const { pager, counts } = fakePager(pages);
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "max_pages");
  assert.equal(r.pagesRead, 30);
  assert.equal(counts.next, 29);
});

test("lecturas inválidas al empezar", async () => {
  const t = [table([row(1)])];
  const reason = async (v: CmrPageView) => {
    const { pager } = fakePager([v]);
    const r = await readAllCmrPages(pager, v, OPTS);
    assert.ok(!r.ok);
    return r.reason;
  };
  assert.equal(await reason({ state: state("2"), tables: t }), "not_first_page");
  assert.equal(await reason({ state: state("x"), tables: t }), "bad_page_number");
  assert.equal(await reason({ state: state("1", { count: 2 }), tables: t }), "ambiguous_pager");
});

test("las filas idénticas de páginas distintas sobreviven con ids distintos", async () => {
  const { pager } = fakePager(fixturePages());
  const r = await run(pager);
  assert.ok(r.ok);
  const merged = mergeCmrPages(r.pages.flat());
  assert.equal(merged.repeated, 0);
  const rows = classifyCmrTables(merged.tables).posted;
  assert.equal(rows.length, 11);
  const n = normalizeCmrRows(rows, { status: "posted", todayCl: "2026-11-20" });
  assert.equal(n.movements.length, 11);
  assert.equal(new Set(n.movements.map((m) => m.externalId)).size, 11);
  const ids = (s: string) => n.movements.filter((m) => m.description.includes(s)).map((m) => m.externalId);
  assert.equal(new Set(ids("PEAJE")).size, 3);
  assert.equal(new Set(ids("CAFE")).size, 2);
});

// ---- #141 ----
const sum = (billingDate: string | null, billedMinor: number | null, emptyMessage = false) => ({
  billingDate,
  billedMinor,
  emptyMessage,
});
const noPager = { found: false, count: 0, page: "", nextEnabled: false, prevEnabled: false };
const posted = (n: number): CmrTableRaw[] => [table(Array.from({ length: n }, (_, k) => row(k + 1)))];
const mk = (page: string, rows: number, summary?: ReturnType<typeof sum>): CmrPageView => ({
  state: state(page),
  tables: posted(rows),
  summary,
});

test("waitForStableCmrView con reloj falso", async () => {
  const clock = (reads: Array<CmrPageView | null | "throw">) => {
    let t = 0;
    let k = 0;
    return {
      read: async () => {
        const r = reads[Math.min(k++, reads.length - 1)];
        if (r === "throw") throw new Error("x");
        return r;
      },
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
  };
  const A = mk("1", 2);
  const B = mk("2", 2);
  const base = { accept: (v: CmrPageView) => v.state.page === "1", stableMs: 1000, timeoutMs: 20_000, everyMs: 250 };

  const c1 = clock([A]);
  const r1 = await waitForStableCmrView({ ...base, ...c1 });
  assert.ok(r1.view);
  assert.ok(c1.now() >= 1000);

  // A, no aceptada, A, A...: la cuenta se reinicia en la segunda A
  const c2 = clock([A, B, A]);
  const r2 = await waitForStableCmrView({ ...base, ...c2 });
  assert.ok(r2.view);
  assert.ok(c2.now() >= 500 + 1000, `now=${c2.now()}`);

  const c3 = clock([B, null]);
  const r3 = await waitForStableCmrView({ ...base, timeoutMs: 2000, ...c3 });
  assert.equal(r3.view, null);
  assert.equal(r3.last, B);

  const c4 = clock(["throw", "throw", A]);
  const r4 = await waitForStableCmrView({ ...base, ...c4 });
  assert.ok(r4.view);
});

test("un clic ignorado una vez se repite y se avanza", async () => {
  const { pager, counts } = fakePager(fixturePages(), { ignoreClicks: [2] });
  const r = await run(pager);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 3);
  assert.equal(r.retriedClicks, 1);
  assert.equal(counts.next, 3);
});

test("dos clics ignorados seguidos: stuck con retriedClick", async () => {
  const { pager } = fakePager(fixturePages(), { ignoreClicks: [1, 2] });
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
  assert.equal(r.retriedClick, true);
  assert.equal(r.observed?.state.page, "1");
  assert.equal(r.pagesRead, 1);
});

test("cambio a medias: número nuevo con tabla vieja no obliga a clicar de nuevo", async () => {
  const p = fixturePages();
  const lag = new Map([[1, { state: state("2"), tables: p[0].tables }]]);
  const { pager, counts } = fakePager(p, { lag });
  const r = await run(pager);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 3);
  assert.equal(r.retriedClicks, 0);
  assert.equal(counts.next, 2);
});

test("página nueva con 0 filas que nunca se llena: stuck", async () => {
  const p = fixturePages();
  const { pager } = fakePager([p[0], { state: state("2"), tables: [table([])] }]);
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
});

test("salto de número: stuck sin reintento", async () => {
  const p = fixturePages();
  const { pager, counts } = fakePager([p[0], { state: state("3"), tables: p[1].tables }]);
  const r = await run(pager);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
  assert.equal(counts.next, 1);
});

test("classifyCmrStuck", () => {
  const cur = mk("1", 2);
  assert.equal(classifyCmrStuck(cur, null, "2"), "no_effect");
  assert.equal(classifyCmrStuck(cur, cur, "2"), "no_effect");
  assert.equal(classifyCmrStuck(cur, { state: state("2"), tables: cur.tables }, "2"), "partial");
  assert.equal(classifyCmrStuck(cur, { state: state("1"), tables: posted(3) }, "2"), "partial");
  assert.equal(classifyCmrStuck(cur, { state: state("5"), tables: posted(3) }, "2"), "other");
});

test("cmrStatementReady", () => {
  const B = "19/10/2026";
  assert.equal(cmrStatementReady(mk("2", 3), B, null), false);
  assert.equal(cmrStatementReady(mk("1", 3), B, cmrPageFingerprint(posted(3))), false);
  assert.equal(cmrStatementReady(mk("1", 3), B, cmrPageFingerprint(posted(2))), true);
  assert.equal(cmrStatementReady({ state: noPager, tables: posted(3) }, B, null), true);
  assert.equal(cmrStatementReady({ state: noPager, tables: posted(19) }, B, null), true);
  assert.equal(cmrStatementReady({ state: noPager, tables: posted(20) }, B, null), false);
  assert.equal(cmrStatementReady({ state: noPager, tables: posted(25) }, B, null), false);
  assert.equal(cmrStatementReady({ ...mk("1", 25), state: state("1") }, B, null), true);
  assert.equal(cmrStatementReady(mk("1", 0, sum(B, 0)), B, null), true);
  assert.equal(cmrStatementReady(mk("1", 0, sum(B, 5000)), B, null), false);
  assert.equal(cmrStatementReady(mk("1", 0, sum("19/09/2026", 0)), B, null), false);
});

test("cmrStatementTimeoutAccept", () => {
  const B = "19/10/2026";
  assert.equal(cmrStatementTimeoutAccept(mk("1", 0, sum(B, 0)), B), true);
  assert.equal(cmrStatementTimeoutAccept(mk("1", 0, sum(null, null, true)), B), false);
  assert.equal(cmrStatementTimeoutAccept(null, B), false);
});

test("cmrEmptyStatementVerdict", () => {
  const B = "19/10/2026";
  const v = (postedRows: number, summary: ReturnType<typeof sum> | null) =>
    cmrEmptyStatementVerdict({ postedRows, billing: B, summary });
  assert.equal(v(3, null).verdict, "has_rows");
  assert.equal(v(0, sum(B, 0)).verdict, "empty_ok");
  assert.equal(v(0, sum(B, -100)).verdict, "empty_ok");
  assert.equal(v(0, sum(null, null, true)).verdict, "empty_ok");
  const big = v(0, sum(B, 12345));
  assert.equal(big.verdict, "suspicious");
  assert.ok(big.why.includes("$12.345"), big.why);
  assert.equal(v(0, sum("19/09/2026", 0)).verdict, "suspicious");
  assert.equal(v(0, null).verdict, "suspicious");
  assert.equal(v(0, sum(B, 12345, true)).verdict, "suspicious");
});

test("isRecoverableCmrFailure", () => {
  const all: Record<CmrPagerFailure, boolean> = {
    stuck: true,
    repeated_page: true,
    not_first_page: true,
    unreadable: true,
    statement_not_loaded: true,
    ambiguous_pager: false,
    bad_page_number: false,
    max_pages: false,
  };
  for (const [k, expected] of Object.entries(all)) {
    assert.equal(isRecoverableCmrFailure(k as CmrPagerFailure), expected, k);
  }
});

test("cmrPageSizeWarnings", () => {
  const sizes = (...n: number[]) => n.map((x) => posted(x));
  assert.deepEqual(cmrPageSizeWarnings(sizes(20, 20, 20, 20, 20, 13), 20), []);
  const w = cmrPageSizeWarnings(sizes(20, 19, 13), 20);
  assert.equal(w.length, 1);
  assert.ok(w[0].includes("página 2"));
  assert.deepEqual(cmrPageSizeWarnings(sizes(5), 20), []);
});

test("cmrPostedRowCount ignora pendientes y filas vacías", () => {
  const pending: CmrTableRaw = { headers: ["Pendientes", "Descripción"], rows: [["x", "y"]] };
  const t = table([row(1), ["", " ", "", "", "", ""]]);
  assert.equal(cmrPostedRowCount([pending, t]), 1);
  assert.equal(cmrPostedRowCount([]), 0);
});

test("isOnFirstCmrPage", () => {
  assert.equal(isOnFirstCmrPage(null), false);
  assert.equal(isOnFirstCmrPage({ state: noPager, tables: [] }), true);
  assert.equal(isOnFirstCmrPage(mk("1", 1)), true);
  assert.equal(isOnFirstCmrPage(mk("4", 1)), false);
  assert.equal(isOnFirstCmrPage({ state: state("1", { count: 2 }), tables: [] }), false);
});

test("cmrDiagText", () => {
  const d = {
    sectionFound: true,
    pagerText: "3",
    pagerHtml: "<div>3</div>",
    modalText: "",
    tablesText: "t",
    sectionText: "s",
    html: "",
  };
  const t = cmrDiagText(d, ["+1.0 s 200 host/movement-cc/x"]);
  assert.ok(t.includes("== Paginador (texto) ==\n3"));
  assert.ok(t.includes("host/movement-cc/x"));
  assert.ok(t.includes("Tablas visibles"));
  assert.ok(cmrDiagText(null, []).includes("sin shadow root"));
});
