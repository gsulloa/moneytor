import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import {
  assertSafeToClick,
  classifyCmrLoad,
  cmrEmptyMessageSeen,
  cmrLoadStep,
  classifyCmrTables,
  classifyLoginText,
  dedupeMovements,
  filterRange,
  classifyHomePage,
  isAntibotBlock,
  mergeCmrPages,
  cellText,
  cmrPageFingerprint,
  cmrTableFingerprint,
  isMaintenanceNotice,
  isMaintenanceText,
  normalizeCcRows,
  normalizeCmrRows,
  normalizeRut,
  parseClpAmount,
  parseDmy,
  parseHomeBalances,
  parseInstallments,
  parseCmrInvoicedSummary,
  sameDmy,
  parseProductLinks,
  parseSortvalueDate,
  detectCmrGap,
  pickBillingDates,
  pickCcPeriods,
  productFromText,
} from "./parse.ts";
import type { CcRowRaw, SelectOption } from "./parse.ts";
import { extractCcRows, extractCmrTables, extractLinkTexts, readFixture } from "./html-fixture.ts";

const RANGE = { from: "2026-10-01", to: "2026-11-07" };
const TODAY = "2026-11-07";
const OPTIONS: SelectOption[] = [
  { value: "id-ult", text: "Últimos movimientos" },
  { value: "id-mes", text: "Mes en curso" },
  { value: "10/2026", text: "10/2026" },
  { value: "09/2026", text: "09/2026" },
];

function throwsCode(fn: () => unknown, code: string): BankSyncError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof BankSyncError, "se esperaba BankSyncError");
    assert.equal(e.code, code);
    return e;
  }
  assert.fail("se esperaba que lanzara");
}

test("normalizeRut valida el dígito verificador", () => {
  assert.deepEqual(normalizeRut("12.345.678-5"), {
    body: "12345678",
    dv: "5",
    formatted: "12345678-5",
    compact: "123456785",
  });
  assert.equal(normalizeRut("7.654.321-6").formatted, "7654321-6");
  assert.equal(normalizeRut("10.000.013-k").dv, "K");
  const e = throwsCode(() => normalizeRut("12.345.678-0"), "config");
  assert.ok(!e.message.includes("12345678"));
  throwsCode(() => normalizeRut("12345678k"), "config");
  throwsCode(() => normalizeRut("abc"), "config");
});

test("parseClpAmount", () => {
  assert.deepEqual(parseClpAmount("$ 9.999.999"), { minor: BigInt(9999999), negative: false });
  assert.deepEqual(parseClpAmount("$9.999"), { minor: BigInt(9999), negative: false });
  assert.deepEqual(parseClpAmount("-$250.000"), { minor: BigInt(250000), negative: true });
  assert.deepEqual(parseClpAmount("$-1.000"), { minor: BigInt(1000), negative: true });
  assert.deepEqual(parseClpAmount("$ 12"), { minor: BigInt(12), negative: false });
  assert.equal(parseClpAmount(" "), null);
  assert.equal(parseClpAmount(""), null);
  throwsCode(() => parseClpAmount("$ 1,5"), "provider");
  throwsCode(() => parseClpAmount("abc"), "provider");
});

test("parseSortvalueDate y parseDmy", () => {
  assert.deepEqual(parseSortvalueDate("20261031093000"), {
    date: "2026-10-31",
    stamp: "20261031093000",
  });
  assert.equal(parseSortvalueDate("2026103109300"), null);
  assert.equal(parseSortvalueDate("20261331000000"), null);
  assert.equal(parseSortvalueDate(null), null);
  assert.equal(parseDmy("02/11/2026"), "2026-11-02");
  assert.equal(parseDmy("31-10-2026"), "2026-10-31");
  assert.equal(parseDmy("31/02/2026"), null);
  assert.equal(parseDmy(""), null);
  assert.equal(parseDmy(" "), null);
});

test("parseInstallments", () => {
  assert.deepEqual(parseInstallments("02/06"), { current: 2, total: 6 });
  assert.deepEqual(parseInstallments("01/03"), { current: 1, total: 3 });
  assert.equal(parseInstallments("01/01"), undefined);
  assert.equal(parseInstallments("07/06"), undefined);
  assert.equal(parseInstallments("00/03"), undefined);
  assert.equal(parseInstallments(""), undefined);
});

test("assertSafeToClick bloquea acciones peligrosas", () => {
  for (const t of ["Cerrar sesión", "Transferir", "Pagar", "Pagar o recargar", "Avances y Créditos"]) {
    throwsCode(() => assertSafeToClick(t), "provider");
  }
  assertSafeToClick("Cuenta Corriente 0 000 123456 7");
  assertSafeToClick("CMR Mastercard Elite • • • • 4321");
});

test("parseProductLinks sobre el home sintético", () => {
  const links = parseProductLinks(extractLinkTexts(readFixture("home.html")));
  assert.equal(links.length, 2);
  const [cc, cmr] = links;
  assert.deepEqual(cc.account, {
    ref: "falabella:cc:4567",
    name: "Cuenta Corriente Falabella 4567",
    kind: "checking",
    currency: "CLP",
  });
  assert.deepEqual(cmr.account, {
    ref: "falabella:cmr:4321",
    name: "CMR Mastercard Elite 4321",
    kind: "credit_card",
    currency: "CLP",
  });
  for (const l of links) {
    assert.ok(!/\d{9}/.test(l.account.ref + l.account.name));
    assert.ok(!l.account.name.includes("123456"));
  }
  assert.equal(productFromText("CMR • • • • 9999")?.account.name, "CMR 9999");
  const vista = productFromText("Cuenta Vista 1 234 5678");
  assert.equal(vista?.account.name, "Cuenta Vista Falabella 5678");
  assert.equal(vista?.account.kind, "checking");
  assert.equal(productFromText("Transferir"), null);
});

test("pickCcPeriods", () => {
  const a = pickCcPeriods(RANGE, TODAY, OPTIONS);
  assert.deepEqual(
    a.selections.map((s) => [s.label, s.option.value]),
    [
      ["10/2026", "10/2026"],
      ["Mes en curso", "id-mes"],
    ],
  );
  assert.deepEqual(a.missing, []);
  const b = pickCcPeriods({ from: "2025-10-15", to: "2025-11-30" }, TODAY, OPTIONS);
  assert.deepEqual(b.selections, []);
  assert.deepEqual(b.missing, ["10/2025", "11/2025"]);
});

const CMR_REFS = ["falabella:cmr:4321"];

test("normalizeCcRows sobre la fixture de octubre", () => {
  const rows = extractCcRows(readFixture("cc-2026-10.html"));
  const r = normalizeCcRows(rows, { cmrRefs: CMR_REFS });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.movements.length, 4);
  const [c1, c2, c3, c4] = r.movements;
  assert.equal(c1.date, "2026-10-31");
  assert.equal(c1.direction, "out");
  assert.equal(c1.amountMinor, BigInt(250000));
  assert.equal(c1.description, "TRANSF PARA PAGO TARJETA CMR");
  assert.deepEqual(c1.counterparty, { accountRef: "falabella:cmr:4321" });
  assert.equal(c1.status, "posted");
  assert.equal(c2.direction, "in");
  assert.equal(c2.amountMinor, BigInt(500000));
  assert.equal(c2.description, "TRANSF. DE ANA ROJAS VIDAL");
  assert.equal(c2.counterparty, undefined);
  assert.equal(c3.description, "COMPRA LIDER NUNOA");
  assert.equal(c3.amountMinor, c4.amountMinor);
  assert.equal(c3.date, c4.date);
  assert.notEqual(c3.externalId, c4.externalId);
  for (const m of r.movements) {
    assert.ok(m.externalId.startsWith("cc:"));
    assert.equal(m.externalId.length, 43);
  }
  const again = normalizeCcRows(rows, { cmrRefs: CMR_REFS });
  assert.deepEqual(
    again.movements.map((m) => m.externalId),
    r.movements.map((m) => m.externalId),
  );
  for (const refs of [[], ["a:1", "a:2"]]) {
    assert.equal(normalizeCcRows(rows, { cmrRefs: refs }).movements[0].counterparty, undefined);
  }
});

const cell = (text: string, sortvalue: string | null = null) => ({ text, sortvalue });

test("normalizeCcRows tolera filas raras y falla si todo es inválido", () => {
  const empty: CcRowRaw = [
    cell("12-10-2026", "20261012100000"),
    cell("Sin monto"),
    cell(" ", "0"),
    cell(" ", "0"),
    cell("$ 5"),
  ];
  const good: CcRowRaw = [
    cell("10-10-2026"),
    cell("Compra X"),
    cell("$ 1.000"),
    cell(" ", "0"),
    cell("$ 9"),
  ];
  const r = normalizeCcRows([empty, good], { cmrRefs: [] });
  assert.equal(r.movements.length, 1);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.movements[0].date, "2026-10-10");
  throwsCode(() => normalizeCcRows([empty], { cmrRefs: [] }), "provider");

  const curso = normalizeCcRows(extractCcRows(readFixture("cc-mes-en-curso.html")), {
    cmrRefs: CMR_REFS,
  }).movements;
  assert.equal(curso[0].description, "PAGO SERVICIO AGUA & LUZ");
  assert.equal(curso[0].direction, "out");
  assert.equal(curso[0].amountMinor, BigInt(23450));
  assert.equal(curso[1].direction, "in");
  assert.equal(curso[1].amountMinor, BigInt(12));
});

function cmrFixtures() {
  const ultimos = classifyCmrTables(extractCmrTables(readFixture("cmr-ultimos.html")));
  const facturados = classifyCmrTables(
    extractCmrTables(readFixture("cmr-facturados-25-10-2026.html")),
  );
  return { ultimos, facturados };
}

test("classifyCmrTables separa pendientes y descarta tablas ocultas", () => {
  const { ultimos } = cmrFixtures();
  assert.equal(ultimos.pending.length, 1);
  assert.equal(ultimos.posted.length, 6);
  assert.ok(!ultimos.posted.some((r) => r.description.includes("NO DEBE APARECER")));
  throwsCode(
    () =>
      classifyCmrTables([
        { headers: ["Fecha de compras", "Descripción", "Persona", "Cuotas"], rows: [["01/10/2026"]] },
      ]),
    "provider",
  );
});

const POSTED_HEADERS = ["Fecha de compra", "Descripción", "Persona", "Cuotas", "Monto total"];
const tbl = (headers: string[], rows: string[][]) => ({ headers, rows });

test("mergeCmrPages descarta una tabla repetida y conserva las distintas", () => {
  const a = tbl(POSTED_HEADERS, [["01/10/2026", "COMPRA UNO", "Titular", "01/01", "$1.000"]]);
  const m = mergeCmrPages([a, { headers: [...a.headers], rows: a.rows.map((r) => [...r]) }]);
  assert.equal(m.tables.length, 1);
  assert.equal(m.repeated, 1);
});

test("mergeCmrPages conserva tablas distintas que comparten una fila", () => {
  const shared = ["01/10/2026", "COMPRA UNO", "Titular", "01/01", "$1.000"];
  const a = tbl(POSTED_HEADERS, [shared]);
  const b = tbl(POSTED_HEADERS, [shared, ["02/10/2026", "COMPRA DOS", "Titular", "01/01", "$2.000"]]);
  const m = mergeCmrPages([a, b]);
  assert.equal(m.tables.length, 2);
  assert.equal(m.repeated, 0);
});

test("mergeCmrPages no toca filas iguales dentro de una tabla (índices 0 y 1)", () => {
  const same = ["01/10/2026", "COMPRA UNO", "Titular", "01/01", "$1.000"];
  const m = mergeCmrPages([tbl(POSTED_HEADERS, [same, [...same]])]);
  assert.equal(m.tables[0].rows.length, 2);
  const c = classifyCmrTables(m.tables);
  const n = normalizeCmrRows(c.posted, { status: "posted", todayCl: TODAY });
  assert.equal(n.movements.length, 2);
  assert.notEqual(n.movements[0].externalId, n.movements[1].externalId);
});

test("mergeCmrPages ignora diferencias de espacios", () => {
  const a = tbl(POSTED_HEADERS, [["01/10/2026", "COMPRA  UNO", "Titular", "01/01", "$1.000"]]);
  const b = tbl(POSTED_HEADERS, [["01/10/2026", "COMPRA\u00a0UNO", "Titular", "01/01", "$1.000"]]);
  assert.equal(mergeCmrPages([a, b]).tables.length, 1);
});

test("mergeCmrPages conserva pendientes y facturados con las mismas filas", () => {
  const rows = [["01/10/2026", "COMPRA UNO", "Titular", "01/01", "$1.000"]];
  const pend = tbl(["Pendientes", ...POSTED_HEADERS.slice(1)], rows);
  const m = mergeCmrPages([pend, tbl(POSTED_HEADERS, rows)]);
  assert.equal(m.tables.length, 2);
});

test("normalizeCmrRows: pagos, repetidos, adicional y cuotas", () => {
  const { ultimos } = cmrFixtures();
  const r = normalizeCmrRows(ultimos.posted, { status: "posted", todayCl: TODAY });
  assert.deepEqual(r.warnings, []);
  const [u1, u2, u3, u4, u5] = r.movements;
  assert.equal(u1.direction, "in");
  assert.equal(u1.amountMinor, BigInt(250000));
  assert.equal(u1.description, "PAGO TARJETA CMR");
  assert.equal(u1.date, "2026-11-02");
  assert.equal(u2.direction, "out");
  assert.equal(u2.amountMinor, BigInt(4500));
  assert.notEqual(u2.externalId, u3.externalId);
  assert.equal(u4.description, "COMPRA FALABELLA.COM (ADICIONAL)");
  assert.equal(u4.amountMinor, BigInt(59990));
  assert.deepEqual(u4.installments, { current: 1, total: 3 });
  assert.deepEqual(u5.installments, { current: 2, total: 6 });
  assert.equal(u5.amountMinor, BigInt(600000));
  for (const m of r.movements) assert.ok(m.externalId.startsWith("cmr:"));
});

test("el id es estable entre 'Últimos' y 'Facturados'", () => {
  const { ultimos, facturados } = cmrFixtures();
  const u = normalizeCmrRows(ultimos.posted, { status: "posted", todayCl: TODAY }).movements;
  const f = normalizeCmrRows(facturados.posted, { status: "posted", todayCl: TODAY }).movements;
  const byDesc = (list: typeof u, d: string) => list.find((m) => m.description.includes(d));
  assert.equal(byDesc(u, "JUMBO")?.externalId, byDesc(f, "JUMBO")?.externalId);
  assert.equal(byDesc(u, "ZM")?.externalId, byDesc(f, "ZM")?.externalId);
});

test("dedupeMovements conserva la cuota 1 con el monto total", () => {
  const { ultimos, facturados } = cmrFixtures();
  const u = normalizeCmrRows(ultimos.posted, { status: "posted", todayCl: TODAY }).movements;
  const f = normalizeCmrRows(facturados.posted, { status: "posted", todayCl: TODAY }).movements;
  for (const all of [[...u, ...f], [...f, ...u]]) {
    const d = dedupeMovements(all);
    assert.equal(d.length, all.length - 2);
    const zm = d.filter((m) => m.description.includes("ZM"));
    assert.equal(zm.length, 1);
    assert.equal(zm[0].installments?.current, 1);
    assert.equal(zm[0].amountMinor, BigInt(600000));
    assert.equal(d.filter((m) => m.description.includes("JUMBO")).length, 1);
  }
});

test("pendientes: fecha de hoy y prefijo cmrp", () => {
  const { ultimos } = cmrFixtures();
  const p = normalizeCmrRows(ultimos.pending, { status: "pending", todayCl: TODAY }).movements;
  assert.equal(p.length, 1);
  assert.equal(p[0].date, "2026-11-07");
  assert.equal(p[0].status, "pending");
  assert.ok(p[0].externalId.startsWith("cmrp:"));
});

test("filterRange descarta lo anterior al rango", () => {
  const { facturados } = cmrFixtures();
  const f = normalizeCmrRows(facturados.posted, { status: "posted", todayCl: TODAY }).movements;
  assert.equal(f.length, 3);
  const inRange = filterRange(f, RANGE);
  assert.equal(inRange.length, 2);
  assert.ok(!inRange.some((m) => m.date === "2026-09-28"));
});

test("pickBillingDates", () => {
  assert.deepEqual(pickBillingDates(["25/10/2026", "25/09/2026"], RANGE), ["25/10/2026"]);
  assert.deepEqual(
    pickBillingDates(["25/10/2026", "25/09/2026"], { from: "2026-09-01", to: "2026-11-07" }),
    ["25/09/2026", "25/10/2026"],
  );
  assert.deepEqual(
    pickBillingDates(["25/10/2026", "25/09/2026"], { from: "2026-10-26", to: "2026-11-07" }),
    ["25/10/2026"], // siempre la facturación más reciente, aunque su fecha quede fuera del rango
  );
  assert.deepEqual(pickBillingDates([], RANGE), []);
  assert.deepEqual(pickBillingDates(["xx", "25/10/2026", "31/02/2026"], RANGE), ["25/10/2026"]);
});

test("classifyLoginText e isMaintenanceText", () => {
  assert.equal(classifyLoginText("RUT o clave incorrecta"), "auth");
  assert.equal(classifyLoginText("Tu clave está bloqueada"), "blocked");
  assert.equal(classifyLoginText("Ingresa el código de verificación"), "second_factor");
  assert.equal(classifyLoginText("Confirma que no soy un robot"), "captcha");
  assert.equal(classifyLoginText("¿Olvidaste tu clave?"), null);
  assert.equal(isMaintenanceText("Sitio en mantención"), true);
});

test("isAntibotBlock: 403 o texto de la página de error", () => {
  assert.equal(isAntibotBlock({ status: 403, text: "" }), true);
  assert.equal(
    isAntibotBlock({
      status: 200,
      text: "¡Oops, tuvimos un problema! No pudimos conectarnos a nuestro sitio",
    }),
    true,
  );
  assert.equal(isAntibotBlock({ status: 200, text: "No pudimos conectarnos a nuestro sitio" }), true);
  assert.equal(isAntibotBlock({ status: 200, text: "Mi Cuenta  Hazte cliente" }), false);
  assert.equal(isAntibotBlock({ status: null, text: "Sitio en mantención" }), false);
  assert.equal(isAntibotBlock({ status: 503, text: "" }), false);
});

test("detectCmrGap: estado de cuenta 19/10 y últimos desde 05/11", () => {
  const row = (date: string) => ({ date, description: "X", person: "Titular", total: "$1", installments: "01/01" });
  const ultimos = [row("09/11/2026"), row("05/11/2026"), row("07/11/2026")];
  const latest = { billing: "19/10/2026", rows: [row("14/10/2026"), row("18/10/2026")] };
  const range = { from: "2026-10-11", to: "2026-11-10" };
  assert.deepEqual(detectCmrGap(ultimos, latest, range), { from: "2026-10-19", to: "2026-11-04" });
  // El hueco no se cruza con el rango pedido
  assert.equal(detectCmrGap(ultimos, latest, { from: "2026-11-05", to: "2026-11-10" }), null);
  assert.equal(detectCmrGap(ultimos, latest, { from: "2026-10-01", to: "2026-10-18" }), null);
  // Sin hueco: el estado de cuenta llega hasta el día anterior a «Últimos movimientos»
  assert.equal(detectCmrGap(ultimos, { billing: "04/11/2026", rows: [] }, range), null);
  assert.equal(detectCmrGap(ultimos, { billing: "25/10/2026", rows: [row("04/11/2026")] }, range), null);
  // Sin estado de cuenta o sin filas en «Últimos movimientos»: no se puede afirmar nada
  assert.equal(detectCmrGap(ultimos, null, range), null);
  assert.equal(detectCmrGap([], latest, range), null);
});

const LONG_HOME =
  "Productos Cuentas Tarjetas Créditos Seguros Inversiones Ayuda Sucursales Hazte cliente Simula tu crédito. ".repeat(
    8,
  );

test("isAntibotBlock detecta páginas genéricas de WAF", () => {
  assert.equal(isAntibotBlock({ status: 200, text: "Access Denied. Reference #18.2f3a.1700000000" }), true);
  assert.equal(isAntibotBlock({ status: 200, text: "", title: "Just a moment..." }), true);
  assert.equal(
    isAntibotBlock({ status: 200, text: "Request unsuccessful. Incapsula incident ID: 000-000" }),
    true,
  );
  assert.equal(isAntibotBlock({ status: 200, text: "Hazte cliente Mi Cuenta" }), false);
});

test("isMaintenanceNotice: solo si el aviso es el contenido principal", () => {
  const base = { title: "", headings: [] as string[], text: "" };
  assert.equal(isMaintenanceNotice({ ...base, title: "Sitio en mantención" }), true);
  assert.equal(
    isMaintenanceNotice({ ...base, headings: ["Estamos en mantención"], text: LONG_HOME }),
    true,
  );
  assert.equal(
    isMaintenanceNotice({ ...base, text: "Estamos realizando una mantención programada. Vuelve pronto." }),
    true,
  );
  assert.ok(LONG_HOME.length > 600);
  assert.equal(
    isMaintenanceNotice({ ...base, text: `${LONG_HOME} Cajeros fuera de servicio en sucursal Centro` }),
    false,
  );
  assert.equal(
    isMaintenanceNotice({ ...base, text: `${LONG_HOME} Seguro de mantención de hogar` }),
    false,
  );
  assert.equal(isMaintenanceNotice(base), false);
});

test("classifyHomePage", () => {
  const e = { title: "", headings: [] as string[], text: "" };
  const cases: Array<[string, Parameters<typeof classifyHomePage>[0], string]> = [
    ["403", { ...e, status: 403, loginEntryVisible: false }, "antibot"],
    ["429", { ...e, status: 429, loginEntryVisible: false }, "antibot"],
    [
      "ok con texto sospechoso",
      { ...e, status: 200, loginEntryVisible: true, text: `${LONG_HOME} no disponible temporalmente` },
      "ok",
    ],
    ["ok con aviso corto", { ...e, status: 200, loginEntryVisible: true, text: "Sitio en mantención" }, "ok"],
    [
      "oops",
      {
        ...e,
        status: 200,
        loginEntryVisible: false,
        text: "¡Oops, tuvimos un problema! No pudimos conectarnos a nuestro sitio",
      },
      "antibot",
    ],
    [
      "waf gana a mantención",
      { ...e, status: 200, loginEntryVisible: false, text: "Access Denied Reference #18.abc mantención" },
      "antibot",
    ],
    ["503", { ...e, status: 503, loginEntryVisible: false }, "maintenance"],
    [
      "heading mantención",
      { ...e, status: 200, loginEntryVisible: false, headings: ["Estamos en mantención"] },
      "maintenance",
    ],
    [
      "widget fuera de servicio",
      { ...e, status: 200, loginEntryVisible: false, text: `${LONG_HOME} fuera de servicio` },
      "degraded",
    ],
    ["sin status", { ...e, status: null, loginEntryVisible: false }, "degraded"],
    [
      "seguro de mantención",
      { ...e, status: 200, loginEntryVisible: false, text: `${LONG_HOME} Seguro de mantención` },
      "degraded",
    ],
  ];
  for (const [name, input, expected] of cases) assert.equal(classifyHomePage(input), expected, name);
});

const HOME_CC = "Cuenta Corriente 0 000 123456 7";
const HOME_CMR = "CMR Mastercard •••• 4321";
const homeLinks = parseProductLinks([HOME_CC, HOME_CMR]);
const CC_REF = "falabella:cc:4567";
const CMR_REF = "falabella:cmr:4321";
const homeSummary = (text: string) => {
  const r = parseHomeBalances(text, homeLinks);
  return { ...r, byRef: new Map(r.balances.map((b) => [b.ref, b.report])) };
};

test("parseHomeBalances: monto y etiqueta en la misma línea", () => {
  const r = homeSummary(
    [
      HOME_CC,
      "$1.234.567 Saldo contable",
      "$1.200.000 Saldo disponible",
      HOME_CMR,
      "$500.000 Cupo de compras",
      "$123.456 Cupo utilizado",
    ].join("\n"),
  );
  assert.deepEqual(r.byRef.get(CC_REF), { kind: "balance", balanceMinor: BigInt(1234567) });
  assert.deepEqual(r.byRef.get(CMR_REF), { kind: "card", usedMinor: BigInt(123456) });
  assert.equal(r.balances.length, 2);
  assert.deepEqual(r.warnings, []);
});

test("parseHomeBalances: monto y etiqueta en líneas separadas", () => {
  const r = homeSummary([HOME_CC, "$1.234.567", "Saldo contable", HOME_CMR, "$123.456", "Cupo utilizado"].join("\n"));
  assert.deepEqual(r.byRef.get(CC_REF), { kind: "balance", balanceMinor: BigInt(1234567) });
  assert.deepEqual(r.byRef.get(CMR_REF), { kind: "card", usedMinor: BigInt(123456) });
});

test("parseHomeBalances: separador · y etiquetas con tildes o mayúsculas", () => {
  const r = homeSummary(`${HOME_CC} · $-5.000 SALDO CONTABLE · ${HOME_CMR} · $10 Cupo Utilizado`);
  assert.deepEqual(r.byRef.get(CC_REF), { kind: "balance", balanceMinor: BigInt(-5000) });
  assert.deepEqual(r.byRef.get(CMR_REF), { kind: "card", usedMinor: BigInt(10) });
});

test("parseHomeBalances: navegación duplicada sin montos no afecta", () => {
  const r = homeSummary(
    [HOME_CC, HOME_CMR, "Mi Cuenta", HOME_CC, "$1.000 Saldo contable"].join("\n"),
  );
  assert.equal(r.balances.length, 1);
  assert.deepEqual(r.byRef.get(CC_REF), { kind: "balance", balanceMinor: BigInt(1000) });
});

test("parseHomeBalances: dos valores distintos se descartan con un aviso; el mismo valor repetido se acepta", () => {
  const dup = homeSummary([HOME_CC, "$1.000 Saldo contable", HOME_CC, "$2.000 Saldo contable"].join("\n"));
  assert.equal(dup.balances.length, 0);
  assert.equal(dup.warnings.length, 1);
  const same = homeSummary([HOME_CC, "$1.000 Saldo contable", HOME_CC, "$1.000 Saldo contable"].join("\n"));
  assert.equal(same.balances.length, 1);
  assert.deepEqual(same.warnings, []);
});

test("parseHomeBalances: texto sin etiquetas no da saldos", () => {
  assert.deepEqual(homeSummary([HOME_CC, HOME_CMR, "Hola"].join("\n")).balances, []);
});

const CMR_OK = {
  host: true,
  shadow: true,
  lastLabel: true,
  invoicedLabel: true,
  tables: 0,
  text: "Últimos movimientos Facturados",
};

test("classifyCmrLoad: tablas, vacía y fallos de carga", () => {
  assert.equal(classifyCmrLoad({ ...CMR_OK, tables: 2 }), "tables");
  assert.equal(classifyCmrLoad(CMR_OK), "empty");
  const msg = { ...CMR_OK, text: "No tienes movimientos en este periodo" };
  assert.equal(classifyCmrLoad(msg), "empty");
  assert.equal(cmrEmptyMessageSeen(msg.text), true);
  assert.equal(cmrEmptyMessageSeen(CMR_OK.text), false);
  assert.equal(classifyCmrLoad({ ...CMR_OK, host: false }), "load_failed");
  assert.equal(classifyCmrLoad({ ...CMR_OK, shadow: false }), "load_failed");
  assert.equal(classifyCmrLoad({ ...CMR_OK, invoicedLabel: false }), "load_failed");
  assert.equal(
    classifyCmrLoad({ ...CMR_OK, text: "¡Oops! Tuvimos un problema, inténtalo más tarde" }),
    "load_failed",
  );
  assert.equal(classifyCmrLoad({ ...CMR_OK, text: "Cargando…" }), "load_failed");
  assert.equal(classifyCmrLoad(null), "load_failed");
});

test("cmrLoadStep: mapea veredicto e intento", () => {
  assert.equal(cmrLoadStep("tables", 0), "use_tables");
  assert.equal(cmrLoadStep("tables", 1), "use_tables");
  assert.equal(cmrLoadStep("empty", 0), "empty");
  assert.equal(cmrLoadStep("empty", 1), "empty");
  assert.equal(cmrLoadStep("load_failed", 0), "retry_navigation");
  assert.equal(cmrLoadStep("load_failed", 1), "fail");
});

test("assertSafeToClick: bloquea tarjetas de ofertas de crédito pre aprobado", () => {
  assert.throws(() => assertSafeToClick("Ana, tienes un crédito pre aprobado de $1.000.000"));
  assert.doesNotThrow(() => assertSafeToClick("Cerrar"));
});

test("cmrPageFingerprint ignora espacios y distingue filas y orden; cmrTableFingerprint conserva la huella de #118", () => {
  const r1 = ["01/10/2026", "COMPRA  UNO", "Titular", "01/01", "$1.000"];
  const r1b = ["01/10/2026", "COMPRA UNO", "Titular", "01/01", "$1.000"];
  const r2 = ["02/10/2026", "COMPRA DOS", "Titular", "01/01", "$2.000"];
  const a = tbl(POSTED_HEADERS, [r1, r2]);
  assert.equal(cmrPageFingerprint([a]), cmrPageFingerprint([tbl(POSTED_HEADERS, [r1b, r2])]));
  assert.notEqual(cmrPageFingerprint([a]), cmrPageFingerprint([tbl(POSTED_HEADERS, [r2, r1])]));
  assert.notEqual(cmrPageFingerprint([a]), cmrPageFingerprint([tbl(POSTED_HEADERS, [r1])]));
  assert.equal(
    cmrTableFingerprint(a),
    JSON.stringify([POSTED_HEADERS.map(cellText), [r1, r2].map((r) => r.map(cellText))]),
  );
});

test("parseCmrInvoicedSummary lee fecha y monto de la cabecera", () => {
  assert.deepEqual(
    parseCmrInvoicedSummary(
      "Fecha de facturación\n19/10/2026\nMonto facturado\n $1.234.567\nFecha de vencimiento\n05/11/2026\nPago minimo\n $100.000",
    ),
    { billingDate: "19/10/2026", billedMinor: 1234567, emptyMessage: false },
  );
  assert.equal(parseCmrInvoicedSummary("Monto facturado -$5.000").billedMinor, -5000);
  assert.equal(parseCmrInvoicedSummary("Monto facturado $ -5.000").billedMinor, -5000);
  const zero = parseCmrInvoicedSummary("Fecha de facturación 19/11/2026 Monto facturado $0");
  assert.equal(zero.billedMinor, 0);
  assert.ok(!Object.is(zero.billedMinor, -0));
  const none = parseCmrInvoicedSummary("Otro texto");
  assert.equal(none.billingDate, null);
  assert.equal(none.billedMinor, null);
  assert.equal(parseCmrInvoicedSummary("No tienes movimientos en este periodo").emptyMessage, true);
  assert.equal(parseCmrInvoicedSummary("Fecha de facturación 31/02/2026").billingDate, null);
});

test("sameDmy compara fechas dd/mm/aaaa", () => {
  assert.equal(sameDmy("19/10/2026", " 19/10/2026 "), true);
  assert.equal(sameDmy(null, "19/10/2026"), false);
  assert.equal(sameDmy("19/10/2026", "19/11/2026"), false);
});
