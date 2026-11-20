import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DEFAULT_IMPORT_OPTIONS,
  NOTE_HEADER_ALIASES,
  buildImportLegs,
  buildImportPreview,
  cellToMinor,
  collectNewCategories,
  confirmImportRequestSchema,
  decodeCsvBytes,
  importRowCountLabel,
  excelSerialToIso,
  isTooFarInFuture,
  markDuplicates,
  normalizeRawRow,
  parseCsv,
  parseImportDate,
  parseImportMatrix,
  parseImportType,
  planImport,
  resolveImportRow,
  rowStatus,
  type CellValue,
  type ImportAccountRef,
  type ImportCategoryRef,
  type ImportResolveContext,
  type ImportRowPayload,
  type NormalizedRow,
  type RawImportRow,
} from "./import.ts";
import { IMPORT_COLUMN_DOCS, buildTemplateCsv } from "./import-template.ts";

const accounts: ImportAccountRef[] = [
  { id: "a1", name: "Banco", currency: "CLP", archived: false },
  { id: "a2", name: "Euros", currency: "EUR", archived: false },
  { id: "a3", name: "Vieja", currency: "CLP", archived: true },
  { id: "a4", name: "Duplicada", currency: "CLP", archived: false },
  { id: "a5", name: "duplicada", currency: "CLP", archived: false },
];
const categories: ImportCategoryRef[] = [
  { id: "c1", name: "Comida", kind: "expense", archived: false },
  { id: "c2", name: "Sueldo", kind: "income", archived: false },
  { id: "c3", name: "Antigua", kind: "expense", archived: true },
];
const TODAY = "2026-11-07";
const ctx = (createMissingCategories = false): ImportResolveContext => ({
  accounts,
  categories,
  today: TODAY,
  createMissingCategories,
});

function raw(line: number, cells: Record<string, CellValue>): RawImportRow {
  return { line, cells: cells as RawImportRow["cells"] };
}
const base = { date: "05-11-2026", type: "Gasto", account: "Banco", category: "Comida", amount: "1000" };
function payload(over: Partial<ImportRowPayload> = {}): ImportRowPayload {
  return {
    line: 2,
    date: "2026-11-05",
    type: "expense",
    account: "Banco",
    toAccount: null,
    category: "Comida",
    amountMinor: 1000,
    amountInMinor: null,
    currency: "CLP",
    toCurrency: null,
    note: null,
    ...over,
  };
}

test("encabezados: repetidos, ignorados y requeridos", () => {
  const r1 = parseImportMatrix([[" FECHA ", "tipo", "Cuenta  destino", "Categoria", "categoría"], []]);
  assert.ok(r1.fileErrors.includes("La columna «categoría» está repetida."));
  const r2 = parseImportMatrix([
    ["Fecha", "Tipo", "Cuenta", "Monto", "Extra"],
    ["a", "b", "c", "d", "e"],
  ]);
  assert.deepEqual(r2.ignoredColumns, ["Extra"]);
  assert.deepEqual(r2.fileErrors, []);
  const r3 = parseImportMatrix([
    ["Fecha", "Tipo", "Cuenta"],
    ["a", "b", "c"],
  ]);
  assert.ok(r3.fileErrors.includes("Falta la columna «Monto»."));
  const r4 = parseImportMatrix([
    ["Fecha", "Tipo", "Cuenta", "Monto"],
    ["a", "b", "c", "1"],
    [null, "", undefined],
    ["d", "e", "f", "2"],
  ]);
  assert.deepEqual(
    r4.rows.map((r) => r.line),
    [2, 4],
  );
  const many = [
    ["Fecha", "Tipo", "Cuenta", "Monto"],
    ...Array.from({ length: 1001 }, () => ["a", "b", "c", "1"]),
  ];
  assert.ok(parseImportMatrix(many).fileErrors[0].includes("1.001"));
  assert.deepEqual(parseImportMatrix([]).fileErrors, ["El archivo está vacío."]);
  assert.deepEqual(parseImportMatrix([["Fecha", "Tipo", "Cuenta", "Monto"]]).fileErrors, [
    "El archivo no tiene filas con datos.",
  ]);
});

test("fechas", () => {
  const iso = (v: CellValue) => {
    const r = parseImportDate(v);
    return r.ok ? r.iso : null;
  };
  assert.equal(iso(new Date(Date.UTC(2026, 10, 5))), "2026-11-05");
  assert.equal(excelSerialToIso(46000), "2025-12-09");
  assert.equal(iso(46000), "2025-12-09");
  assert.equal(iso(46000.75), "2025-12-09");
  for (const s of ["05-11-2026", "5/11/2026", "2026-11-05"]) assert.equal(iso(s), "2026-11-05");
  for (const s of ["31-02-2026", "2026/11/05", "abc", ""]) assert.equal(iso(s), null);
  assert.equal(isTooFarInFuture("2026-11-08", "2026-11-07"), false);
  assert.equal(isTooFarInFuture("2026-11-09", "2026-11-07"), true);
});

test("tipos", () => {
  const cases = [
    ["Gasto", "expense"],
    ["g", "expense"],
    [" INGRESO ", "income"],
    ["T", "transfer"],
    ["Transferéncia", "transfer"],
  ] as const;
  for (const [v, t] of cases) assert.equal(parseImportType(v), t);
  assert.equal(parseImportType("x"), null);
  assert.equal(parseImportType(""), null);
});

test("montos", () => {
  const m = (v: CellValue, c: Parameters<typeof cellToMinor>[1]) => {
    const r = cellToMinor(v, c);
    return r.ok ? r.minor : null;
  };
  assert.equal(m("12.990", "CLP"), 12990);
  assert.equal(m("1.234,56", "USD"), 123456);
  assert.equal(m("1234.56", "EUR"), 123456);
  assert.equal(m("13,50", "EUR"), 1350);
  assert.equal(m(12990, "CLP"), 12990);
  assert.equal(m(13.5, "EUR"), 1350);
  assert.equal(m(0.1 + 0.2, "USD"), 30);
  assert.equal(m(1.234, "EUR"), null);
  for (const v of ["abc", 0, "-5", -5, "12,5", "", null, true]) assert.equal(m(v, "CLP"), null);
});

test("csv", () => {
  assert.deepEqual(parseCsv("a;b;c\n1;2;3\n"), [
    ["a", "b", "c"],
    ["1", "2", "3"],
  ]);
  assert.deepEqual(parseCsv("a,b\r\n1,2"), [
    ["a", "b"],
    ["1", "2"],
  ]);
  assert.deepEqual(parseCsv('a;b\n"x;y";"di ""hola"""\n"l1\nl2";z'), [
    ["a", "b"],
    ["x;y", 'di "hola"'],
    ["l1\nl2", "z"],
  ]);
  assert.deepEqual(parseCsv("﻿a,b\n1,2"), [
    ["a", "b"],
    ["1", "2"],
  ]);
  assert.equal(
    decodeCsvBytes(Uint8Array.from([0x43, 0x61, 0x74, 0x65, 0x67, 0x6f, 0x72, 0xed, 0x61])),
    "Categoría",
  );
  assert.equal(decodeCsvBytes(new TextEncoder().encode("﻿ñ")), "ñ");
});

test("normalizacion y resolucion de filas", () => {
  const n = (cells: Record<string, CellValue>) => normalizeRawRow(raw(2, { ...base, ...cells }), accounts);
  assert.equal(n({ account: "banco" }).errors.length, 0);
  assert.ok(n({ account: "Nada" }).errors[0].includes("No existe la cuenta"));
  assert.ok(n({ account: "Vieja" }).errors[0].includes("archivada"));
  assert.ok(n({ account: "Duplicada" }).errors[0].includes("más de una cuenta activa"));
  const tr = { type: "Transferencia", category: "" };
  assert.ok(n(tr).errors.includes("Falta la cuenta destino de la transferencia."));
  assert.ok(
    n({ ...tr, toAccount: "Banco" }).errors.includes("La cuenta destino debe ser distinta de la de origen."),
  );
  assert.ok(
    n({ ...tr, toAccount: "Euros" }).errors.includes(
      "Falta el monto destino (las cuentas tienen monedas distintas).",
    ),
  );
  const ok = n({ ...tr, toAccount: "Euros", amountIn: "13,50" });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.payload?.amountInMinor, 1350);
  assert.equal(ok.payload?.toCurrency, "EUR");
  assert.ok(n({ currency: "USD" }).errors[0].includes("no coincide"));
  assert.ok(n({ amount: "12,5" }).errors[0].startsWith("Monto:"));
  assert.ok(n({ note: "x".repeat(501) }).errors[0].includes("500"));
  assert.ok(!n({ category: "" }).errors.includes("Falta la categoría."));
  assert.equal(n({ category: "" }).payload?.category, null);
  assert.ok(n({ toAccount: "Euros" }).errors[0].includes("Cuenta destino"));

  // Resolución (servidor / vista previa)
  const asIncome = payload({ type: "income", category: "Comida" });
  assert.ok(resolveImportRow(asIncome, ctx()).errors[0].includes("es de gasto, no de ingreso"));
  assert.ok(resolveImportRow(asIncome, ctx(true)).errors[0].includes("es de gasto"));
  assert.ok(resolveImportRow(payload({ category: "Antigua" }), ctx()).errors[0].includes("archivada"));
  assert.ok(
    resolveImportRow(payload({ category: "Bonos" }), ctx()).errors[0].includes("No existe la categoría"),
  );
  const created = resolveImportRow(payload({ category: "Bonos" }), ctx(true));
  assert.deepEqual(created.errors, []);
  assert.equal(created.newCategory?.key, "expense:bonos");
  assert.ok(
    resolveImportRow(payload({ category: "x".repeat(41) }), ctx(true)).errors[0].includes("supera 40"),
  );
  assert.ok(
    resolveImportRow(payload({ date: "2026-11-09" }), ctx()).errors[0].includes("posterior a mañana"),
  );
  assert.ok(resolveImportRow(payload({ currency: "USD" }), ctx()).errors[0].includes("cambió"));
  assert.ok(resolveImportRow(payload({ account: "Ajena" }), ctx()).errors[0].includes("No existe la cuenta"));

  const rows = [
    resolveImportRow(payload({ line: 2, category: "Bonos" }), ctx(true)),
    resolveImportRow(payload({ line: 3, category: "bonos", amountMinor: 5 }), ctx(true)),
  ];
  assert.equal(collectNewCategories(rows).length, 1);
});

test("duplicados", () => {
  const a = resolveImportRow(payload({ line: 2, note: null }), ctx());
  const b = resolveImportRow(payload({ line: 5, note: "" }), ctx());
  const other = resolveImportRow(payload({ line: 6, amountMinor: 7 }), ctx());
  markDuplicates([a, b, other], new Set());
  assert.equal(a.duplicateOf, null);
  assert.equal(b.duplicateOf, 2);
  assert.equal(other.duplicateOf, null);

  const c = resolveImportRow(payload({ line: 7 }), ctx());
  markDuplicates([c], new Set([7]));
  assert.equal(c.duplicateOf, "db");
  assert.equal(rowStatus(c, [], [], { createMissingCategories: false, skipDuplicates: true }).willImport, false);
  assert.equal(rowStatus(c, [], [], { createMissingCategories: false, skipDuplicates: false }).willImport, true);
  assert.equal(rowStatus(c, [], [], DEFAULT_IMPORT_OPTIONS).status, "warning");
});

test("schema estricto", () => {
  const valid = { fileName: "a.csv", createMissingCategories: false, skipDuplicates: true, rows: [payload()] };
  assert.equal(confirmImportRequestSchema.safeParse(valid).success, true);
  const withIds = { ...valid, rows: [{ ...payload(), accountId: "x" }] };
  assert.equal(confirmImportRequestSchema.safeParse(withIds).success, false);
  assert.equal(confirmImportRequestSchema.safeParse({ ...valid, userId: "x" }).success, false);
  const many = Array.from({ length: 1001 }, (_, i) => payload({ line: i + 2 }));
  assert.equal(confirmImportRequestSchema.safeParse({ ...valid, rows: many }).success, false);
  assert.equal(confirmImportRequestSchema.safeParse({ ...valid, rows: [payload(), payload()] }).success, false);
});

test("legs y plan", () => {
  const t = resolveImportRow(
    payload({ type: "transfer", category: null, toAccount: "Euros", toCurrency: "EUR", amountMinor: 15000, amountInMinor: 1350, note: "n" }),
    ctx(),
  );
  assert.deepEqual(t.errors, []);
  const inc = resolveImportRow(payload({ line: 3, type: "income", category: "Bonos" }), ctx(true));
  let n = 0;
  const legs = buildImportLegs([t, inc], new Map([["income:bonos", "NEWCAT"]]), () => `g${++n}`);
  assert.equal(legs.length, 3);
  assert.deepEqual(
    legs.map((l) => l.direction),
    ["out", "in", null],
  );
  assert.equal(legs[0].group_id, "g1");
  assert.equal(legs[1].group_id, "g1");
  assert.deepEqual([legs[0].account_id, legs[1].account_id], ["a1", "a2"]);
  assert.deepEqual([legs[0].amount_minor, legs[1].amount_minor], [15000, 1350]);
  assert.deepEqual([legs[0].currency, legs[1].currency], ["CLP", "EUR"]);
  assert.equal(legs[2].category_id, "NEWCAT");
  assert.equal(legs[2].new_category, true);

  const plan = planImport(
    [payload({ line: 2 }), payload({ line: 3 }), payload({ line: 4, amountMinor: 9 })],
    ctx(),
    true,
    new Set(),
  );
  assert.equal(plan.skippedDuplicates, 1);
  assert.equal(plan.toInsert.length, 2);
  const bad = planImport([payload({ line: 2, account: "Ajena" })], ctx(), true, new Set());
  assert.equal(bad.errors[0].line, 2);
  assert.equal(bad.toInsert.length, 0);
});

test("plantilla CSV pasa por el parser y la normalizacion", () => {
  const parsed = parseImportMatrix(parseCsv(buildTemplateCsv()));
  assert.deepEqual(parsed.fileErrors, []);
  assert.equal(parsed.rows.length, 3);
  const accs: ImportAccountRef[] = [
    { id: "x1", name: "Banco Estado", currency: "CLP", archived: false },
    { id: "x2", name: "Cuenta Euros", currency: "EUR", archived: false },
  ];
  const norm = parsed.rows.map((r) => normalizeRawRow(r, accs));
  for (const r of norm) assert.deepEqual(r.errors, []);
  assert.equal(norm[2].payload?.amountInMinor, 1350);
  assert.equal(norm[1].payload?.amountMinor, 1500000);
});

const fixture = (name: string) =>
  decodeCsvBytes(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

test("fixtures", () => {
  const semi = parseImportMatrix(parseCsv(fixture("import-semicolon.csv")));
  assert.deepEqual(semi.fileErrors, []);
  const norm: NormalizedRow[] = semi.rows.map((r) => normalizeRawRow(r, accounts));
  assert.equal(norm.length, 3);
  for (const r of norm) assert.deepEqual(r.errors, []);
  assert.equal(norm[0].payload?.note, "Super; mercado");
  assert.equal(norm[0].display.note, "Super; mercado");
  assert.equal(norm[1].display.note, "");

  const errs = parseImportMatrix(parseCsv(fixture("import-errors.csv")));
  const out = errs.rows.map((r) => normalizeRawRow(r, accounts));
  assert.ok(out[0].errors[0].includes("No existe la cuenta «Inexistente»"));
  assert.ok(out[1].errors[0].includes("Tipo inválido: «X»"));
  assert.ok(out[2].errors[0].startsWith("Monto:"));
  assert.ok(out[3].errors.includes("Falta la cuenta destino de la transferencia."));
  const preview = buildImportPreview(
    out,
    { accounts, categories, today: TODAY },
    DEFAULT_IMPORT_OPTIONS,
    new Set(),
    new Map(),
  );
  assert.equal(preview.counts.error, 5);
  assert.ok(preview.rows[4].messages[0].includes("es de ingreso, no de gasto"));
  assert.equal(preview.counts.toImport, 0);
});

test("encabezados: alias de nota", () => {
  for (const alias of NOTE_HEADER_ALIASES) {
    const variants = [
      alias,
      alias.toUpperCase(),
      alias.normalize("NFD").replace(/\p{Diacritic}/gu, ""),
    ];
    for (const variant of variants) {
      const p = parseImportMatrix([
        ["Fecha", "Tipo", "Cuenta", "Monto", variant],
        ["05-11-2026", "Gasto", "Banco", "1000", "Hola"],
      ]);
      assert.deepEqual(p.fileErrors, [], variant);
      assert.deepEqual(p.ignoredColumns, [], variant);
      assert.equal(p.rows[0].cells.note, "Hola", variant);
    }
  }
  const p = parseImportMatrix([
    ["Fecha", "Tipo", "Cuenta", "Cuenta destino", "Categoría", "Monto", "Monto destino", "Moneda", "Glosa"],
    ["05-11-2026", "Gasto", "Banco", "Euros", "Comida", "1000", "2", "CLP", "Nota X"],
  ]);
  assert.deepEqual(p.fileErrors, []);
  assert.deepEqual(p.ignoredColumns, []);
  assert.equal(p.rows[0].cells.category, "Comida");
  assert.equal(p.rows[0].cells.note, "Nota X");
});

test("encabezados: varias columnas de nota", () => {
  const head = ["Fecha", "Tipo", "Cuenta", "Monto"];
  const a = parseImportMatrix([
    [...head, "Descripción", "Detalle"],
    ["05-11-2026", "Gasto", "Banco", "1000", "Desc", "Det"],
  ]);
  assert.deepEqual(a.fileErrors, []);
  assert.deepEqual(a.ignoredColumns, ["Detalle"]);
  assert.equal(a.rows[0].cells.note, "Desc");

  const b = parseImportMatrix([
    [...head, "Glosa", "Nota"],
    ["05-11-2026", "Gasto", "Banco", "1000", "G", "N"],
  ]);
  assert.deepEqual(b.fileErrors, []);
  assert.deepEqual(b.ignoredColumns, ["Glosa"]);
  assert.equal(b.rows[0].cells.note, "N");

  const c = parseImportMatrix([
    [...head, "Glosa", "GLOSA"],
    ["05-11-2026", "Gasto", "Banco", "1000", "G", "H"],
  ]);
  assert.ok(c.fileErrors.includes("La columna «GLOSA» está repetida."));
});

test("display incluye la nota", () => {
  const n = (cells: Record<string, CellValue>) => normalizeRawRow(raw(2, { ...base, ...cells }), accounts);
  const ok = n({ note: "  Super  " });
  assert.equal(ok.display.note, "Super");
  assert.equal(ok.payload?.note, "Super");
  assert.equal(n({}).display.note, "");
  const bad = n({ account: "Nada", note: "Algo" });
  assert.equal(bad.payload, null);
  assert.equal(bad.display.note, "Algo");
  const preview = buildImportPreview(
    [ok],
    { accounts, categories, today: TODAY },
    DEFAULT_IMPORT_OPTIONS,
    new Set(),
    new Map(),
  );
  assert.equal(preview.rows[0].display.note, "Super");
});

test("plantilla documenta los alias de nota", () => {
  const doc = IMPORT_COLUMN_DOCS.find((d) => d.column === "Nota");
  assert.ok(doc);
  for (const alias of NOTE_HEADER_ALIASES) assert.ok(doc.rules.includes(alias), alias);
});

test("importRowCountLabel distingue tickets de movimientos", () => {
  assert.equal(importRowCountLabel("receipts-sync:mercadona 2026-01-01..2026-01-31", 3), "3 tickets");
  assert.equal(importRowCountLabel("receipts-sync:mercadona 2026-01-01..2026-01-31", 1), "1 ticket");
  assert.equal(importRowCountLabel("extracto.xlsx", 1), "1 movimiento");
  assert.equal(importRowCountLabel("extracto.xlsx", 5), "5 movimientos");
  assert.equal(importRowCountLabel("bank-sync:falabella 2026-01-01..2026-01-31", 2), "2 movimientos");
});

test("sin categoría: resolveImportRow exige categoría y la sugerida queda como aviso", () => {
  assert.ok(
    resolveImportRow(payload({ category: null }), ctx()).errors.includes("Falta la categoría."),
  );
  const normalized = {
    line: 2,
    payload: payload({ category: "Comida" }),
    errors: [],
    display: {
      date: "05-11-2026",
      type: "Gasto",
      account: "Banco",
      toAccount: "",
      category: "Comida",
      amount: "$1.000",
      note: "",
    },
    categorySuggested: true,
  };
  const preview = buildImportPreview(
    [normalized],
    { accounts, categories, today: TODAY },
    DEFAULT_IMPORT_OPTIONS,
    new Set(),
    new Map(),
  );
  assert.equal(preview.rows[0].status, "warning");
  assert.equal(preview.rows[0].willImport, true);
  assert.ok(preview.rows[0].messages[0].startsWith("Categoría sugerida: «Comida»"));
});
