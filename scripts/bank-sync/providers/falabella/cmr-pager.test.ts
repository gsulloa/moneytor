import assert from "node:assert/strict";
import { test } from "node:test";
import { readAllCmrPages, rewindCmrToFirstPage } from "./cmr-pager.ts";
import type { CmrPageView, CmrPager, CmrPagerState } from "./cmr-pager.ts";
import { extractCmrPagerPages, readFixture } from "./html-fixture.ts";
import { classifyCmrTables, mergeCmrPages, normalizeCmrRows } from "./parse.ts";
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
  opts: { stuck?: boolean; start?: number; unreadable?: boolean } = {},
) {
  let i = opts.start ?? 0;
  const counts = { next: 0, prev: 0 };
  const pager: CmrPager = {
    read: async () => (opts.unreadable ? null : pages[i]),
    clickNext: async () => {
      counts.next++;
      if (!opts.stuck) i = Math.min(i + 1, pages.length - 1);
    },
    clickPrev: async () => {
      counts.prev++;
      if (!opts.stuck) i = Math.max(i - 1, 0);
    },
    waitFor: async (accept) => (accept(pages[i]) ? pages[i] : null),
  };
  return { pager, counts };
}

const fixturePages = () => extractCmrPagerPages(readFixture("cmr-facturado-paginado.html"));
const OPTS = { maxPages: 30 };

test("recorre las 3 páginas de la fixture", async () => {
  const { pager, counts } = fakePager(fixturePages());
  const r = await readAllCmrPages(pager, OPTS);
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
  const r = await readAllCmrPages(pager, OPTS);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 1);
  assert.equal(r.pagerFound, false);
  assert.equal(counts.next + counts.prev, 0);
});

test("una página con «avanzar» deshabilitado: 1 página, 0 clics", async () => {
  const { pager, counts } = fakePager([
    { state: state("1", { nextEnabled: false }), tables: [table([row(1)])] },
  ]);
  const r = await readAllCmrPages(pager, OPTS);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 1);
  assert.equal(counts.next, 0);
});

test("atascado: el clic no cambia nada", async () => {
  const { pager } = fakePager(fixturePages(), { stuck: true });
  const r = await readAllCmrPages(pager, OPTS);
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
  const r = await readAllCmrPages(pager, OPTS);
  assert.ok(!r.ok);
  assert.equal(r.reason, "stuck");
});

test("página repetida: la 3 es idéntica a la 1", async () => {
  const p = fixturePages();
  const { pager } = fakePager([p[0], p[1], { state: state("3"), tables: p[0].tables }]);
  const r = await readAllCmrPages(pager, OPTS);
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
  const r = await readAllCmrPages(pager, OPTS);
  assert.ok(!r.ok);
  assert.equal(r.reason, "max_pages");
  assert.equal(r.pagesRead, 30);
  assert.equal(counts.next, 29);
});

test("lecturas inválidas al empezar", async () => {
  const t = [table([row(1)])];
  const reason = async (v: CmrPageView | null) => {
    const { pager } = fakePager(v ? [v] : [], { unreadable: v === null });
    const r = await readAllCmrPages(pager, OPTS);
    assert.ok(!r.ok);
    return r.reason;
  };
  assert.equal(await reason({ state: state("2"), tables: t }), "not_first_page");
  assert.equal(await reason({ state: state("x"), tables: t }), "bad_page_number");
  assert.equal(await reason({ state: state("1", { count: 2 }), tables: t }), "ambiguous_pager");
  assert.equal(await reason(null), "unreadable");
});

test("rewind: desde la página 3 hace 2 clics; desde la 1, ninguno", async () => {
  const a = fakePager(fixturePages(), { start: 2 });
  const r = await rewindCmrToFirstPage(a.pager, OPTS);
  assert.ok(r.ok);
  assert.equal(r.clicks, 2);
  assert.equal(a.counts.prev, 2);

  const b = fakePager(fixturePages());
  const r2 = await rewindCmrToFirstPage(b.pager, OPTS);
  assert.ok(r2.ok);
  assert.equal(r2.clicks, 0);
});

test("rewind: atrás deshabilitado fuera de la página 1, clic sin efecto y sin paginador", async () => {
  const p = fixturePages();
  const disabled = fakePager([{ state: { ...p[2].state, prevEnabled: false }, tables: p[2].tables }]);
  const r = await rewindCmrToFirstPage(disabled.pager, OPTS);
  assert.ok(!r.ok);
  assert.equal(r.reason, "rewind_failed");

  const stuck = fakePager(fixturePages(), { start: 2, stuck: true });
  const r2 = await rewindCmrToFirstPage(stuck.pager, OPTS);
  assert.ok(!r2.ok);
  assert.equal(r2.reason, "stuck");

  const none = fakePager([
    {
      state: { found: false, count: 0, page: "", nextEnabled: false, prevEnabled: false },
      tables: [],
    },
  ]);
  const r3 = await rewindCmrToFirstPage(none.pager, OPTS);
  assert.ok(r3.ok);
  assert.equal(r3.clicks, 0);
});

test("las filas idénticas de páginas distintas sobreviven con ids distintos", async () => {
  const { pager } = fakePager(fixturePages());
  const r = await readAllCmrPages(pager, OPTS);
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
