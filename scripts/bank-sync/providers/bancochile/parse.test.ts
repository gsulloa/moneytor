import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError, exitCodeFor } from "../../core/errors.ts";
import { hasTransferHint } from "../../core/text.ts";
import {
  bchAccounts,
  bchAntibotError,
  bchCaptchaHeadlessError,
  cartolaWindows,
  chileMidnightIso,
  classifyChallenge,
  classifyLoginPage,
  decimalToMinor,
  mergeCardMovements,
  nextCartolaPage,
  parseCartolaAvailable,
  normalizeBilledInternacional,
  normalizeBilledNacional,
  normalizeCartola,
  normalizeRut,
  normalizeUnbilled,
  parseProducts,
  rutLoginVariants,
  scrubForCapture,
  selectBillingPeriods,
} from "./parse.ts";

const RANGE = { from: "2026-10-01", to: "2026-10-31" };
const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/bancochile/fixtures/${name}`, "utf8"));

test("normalizeRut valida el dígito verificador sin filtrar el valor", () => {
  assert.equal(normalizeRut("12.345.678-5"), "12345678-5");
  assert.equal(normalizeRut("10.000.013-k"), "10000013-K");
  assert.equal(normalizeRut("123456785"), "12345678-5");
  assert.throws(
    () => normalizeRut("12345678-4"),
    (e) => e instanceof BankSyncError && e.code === "config" && !e.message.includes("12345678"),
  );
});

test("rutLoginVariants entrega formato compacto y con guion", () => {
  assert.deepEqual(rutLoginVariants("12345678-5"), { compact: "123456785", dashed: "12345678-5" });
});

test("chileMidnightIso respeta el horario de verano e invierno", () => {
  assert.equal(chileMidnightIso("2026-08-01"), "2026-08-01T04:00:00.000Z");
  assert.equal(chileMidnightIso("2026-01-15"), "2026-01-15T03:00:00.000Z");
  assert.equal(chileMidnightIso("2026-10-01"), "2026-10-01T03:00:00.000Z");
  assert.equal(chileMidnightIso("2026-10-31"), "2026-10-31T03:00:00.000Z");
});

test("cartolaWindows parte el rango en tramos de 45 días", () => {
  assert.deepEqual(cartolaWindows({ from: "2026-07-01", to: "2026-10-31" }), [
    { from: "2026-07-01", to: "2026-08-14" },
    { from: "2026-08-15", to: "2026-09-28" },
    { from: "2026-09-29", to: "2026-10-31" },
  ]);
  assert.deepEqual(cartolaWindows({ from: "2026-10-05", to: "2026-10-05" }), [
    { from: "2026-10-05", to: "2026-10-05" },
  ]);
});

test("nextCartolaPage lee la paginación", () => {
  assert.equal(nextCartolaPage(fx("cartola-p1.json")), 101);
  assert.equal(nextCartolaPage(fx("cartola-p2.json")), null);
});

test("parseProducts arma cuentas: dedup de CTD, tarjetas nacional/internacional, sin LCD ni SCS", () => {
  const p = parseProducts(fx("productos.json"), null);
  const accounts = bchAccounts(p);
  assert.deepEqual(
    accounts.map((a) => a.ref),
    [
      "bancochile:cc:5671",
      "bancochile:tc:1111:CLP",
      "bancochile:tc:1111:USD",
      "bancochile:tc:2222:CLP",
      "bancochile:tc:2222:USD",
    ],
  );
  assert.equal(p.checking.length, 1);
  assert.equal(p.cards[0].tipoTarjeta, "Visa Infinite  ");
  assert.equal(p.cards[0].tipoCliente, "T");
  assert.equal(p.cards[0].nombreTarjeta, "PEREZ SOTO MARIA JOSE");
  assert.equal(p.cards[0].displayName, "Visa Infinite");
  assert.deepEqual(
    accounts.map((a) => a.currency),
    ["CLP", "CLP", "USD", "CLP", "USD"],
  );
  for (const a of accounts) assert.ok(!a.ref.includes("12345671"));
});

test("normalizeCartola normaliza, filtra el rango y arma contraparte", () => {
  const moves = [
    ...normalizeCartola(fx("cartola-p1.json"), RANGE),
    ...normalizeCartola(fx("cartola-p2.json"), RANGE),
  ];
  assert.equal(moves.length, 4);
  const c1 = moves[0];
  assert.equal(c1.externalId, "cc:20261003 10:15:00:100000:abono:1");
  assert.equal(c1.date, "2026-10-03");
  assert.equal(c1.amountMinor, BigInt(100000));
  assert.equal(c1.direction, "in");
  assert.deepEqual(c1.counterparty, { name: "WISE CHILE SPA" });
  assert.ok(c1.description.includes("WISE CHILE SPA"));
  assert.equal(hasTransferHint(c1.description), true);
  const c3 = moves.find((m) => m.amountMinor === BigInt(150000));
  assert.ok(c3);
  assert.equal(c3.direction, "out");
  assert.equal(hasTransferHint(c3.description), true);
  for (const m of moves) assert.ok(!m.externalId.includes("12345671"));
});

test("normalizeUnbilled nacional: rango, signos, cuotas y ordinal", () => {
  const u = normalizeUnbilled(fx("tc1111-no-facturados.json"));
  assert.equal(u.fechaFacturacionAnterior, "2026-10-25");
  const moves = mergeCardMovements(u.rows.NAC, [], RANGE);
  assert.ok(!moves.some((m) => m.description === "NETFLIX"));
  assert.equal(moves.length, 5);
  assert.ok(moves.every((m) => m.status === "posted"));
  const pago = moves.find((m) => m.description === "PAGO PESOS TEF");
  assert.ok(pago);
  assert.equal(pago.direction, "in");
  assert.equal(pago.amountMinor, BigInt(150000));
  const cuotas = moves.find((m) => m.description === "FALABELLA RETAIL");
  assert.ok(cuotas);
  assert.deepEqual(cuotas.installments, { current: 1, total: 6 });
  assert.equal(cuotas.amountMinor, BigInt(300000));
  const cafes = moves.filter((m) => m.description === "CAFE ALTO");
  assert.equal(cafes.length, 2);
  assert.notEqual(cafes[0].externalId, cafes[1].externalId);
  const ids = cafes.map((c) => c.externalId).sort();
  assert.ok(ids[1].endsWith(":2"));
  assert.ok(ids[1].startsWith(ids[0]));
});

test("normalizeUnbilled internacional: USD con decimales y moneda de origen", () => {
  const u = normalizeUnbilled(fx("tc1111-no-facturados.json"));
  const moves = mergeCardMovements(u.rows.INT, [], RANGE);
  assert.equal(moves.length, 2);
  const u4 = moves.find((m) => m.description.startsWith("PAYPAL"));
  assert.ok(u4);
  assert.equal(u4.amountMinor, BigInt(1234));
  assert.equal(u4.direction, "out");
  assert.equal(u4.description, "PAYPAL *ITUNESAPPST - EUR 11.50");
  const u7 = moves.find((m) => m.description === "PAGO DOLARES");
  assert.ok(u7);
  assert.equal(u7.direction, "in");
  assert.equal(u7.amountMinor, BigInt(2000));
});

test("normalizeBilledNacional descarta totales y respeta grupos", () => {
  const b = normalizeBilledNacional(fx("tc1111-nacional-2026-10-25.json"));
  const moves = mergeCardMovements([], b.rows, RANGE);
  const by = (d: string) => moves.find((m) => m.description === d);
  assert.equal(moves.length, 5); // B6 total y B7 fuera de rango no aparecen
  assert.equal(by("PAGO PESOS TEF")?.direction, "in");
  assert.deepEqual(by("COMPRA ANTERIOR TIENDA")?.installments, { current: 3, total: 6 });
  assert.equal(by("ABONO POR AJUSTE")?.direction, "in");
  assert.equal(by("IMPUESTO DECRETO LEY 3475")?.direction, "out");
  assert.equal(by("PELUQUERIA"), undefined);
  assert.equal(b.rows.filter((r) => r.glosa === "PELUQUERIA").length, 1);
});

test("normalizeBilledInternacional entrega solo filas reales", () => {
  const b = normalizeBilledInternacional(fx("tc1111-internacional-2026-10-25.json"));
  assert.equal(b.skippedNoDate, 0);
  assert.equal(b.rows.length, 2);
  const pago = b.rows.find((r) => r.glosa === "PAGO DOLARES");
  assert.ok(pago);
  assert.equal(pago.movement.direction, "in");
  assert.equal(pago.amountMinor, BigInt(3000));
  const compra = b.rows.find((r) => r.glosa === "SPOTIFY");
  assert.ok(compra);
  assert.equal(compra.movement.direction, "out");
  assert.equal(compra.amountMinor, BigInt(999));
});

function unbilledFx(montoCompra: number, glosa: string, fecha: string, cuotas = "0") {
  return {
    fechaFacturacionAnterior: Date.parse("2026-10-25T15:00:00.000Z"),
    listaMovNoFactur: [
      {
        origenTransaccion: "NAC",
        fechaTransaccion: Date.parse(`${fecha.split("/").reverse().join("-")}T15:00:00.000Z`),
        fechaTransaccionString: fecha,
        montoCompra,
        glosaTransaccion: glosa,
        montoMonedaOrigen: `${Math.abs(montoCompra)}.00`,
        codigoMonedaOrigen: 152,
        numeroCuotas: cuotas,
        numeroTotalCuotas: cuotas,
      },
    ],
  };
}

test("el externalId es el mismo en no facturado y facturado (D-3)", () => {
  const range = { from: "2026-10-01", to: "2026-11-30" };
  const billed = normalizeBilledNacional(fx("tc1111-nacional-2026-10-25.json")).rows;
  const jumboB = mergeCardMovements([], billed, range).find((m) => m.description === "SUPERMERCADO JUMBO");
  const jumboU = mergeCardMovements(
    normalizeUnbilled(unbilledFx(45000, "SUPERMERCADO JUMBO*", "10/10/2026")).rows.NAC,
    [],
    range,
  )[0];
  assert.ok(jumboB);
  assert.equal(jumboU.externalId, jumboB.externalId);
  const pagoU = mergeCardMovements(
    normalizeUnbilled(unbilledFx(-200000, "PAGO PESOS TEF", "05/10/2026")).rows.NAC,
    [],
    range,
  )[0];
  const pagoB = mergeCardMovements([], billed, range).find((m) => m.description === "PAGO PESOS TEF");
  assert.ok(pagoB);
  assert.equal(pagoU.direction, "in");
  assert.equal(pagoU.externalId, pagoB.externalId);
});

test("mergeCardMovements deja un solo movimiento, con la glosa del facturado", () => {
  const range = { from: "2026-10-01", to: "2026-11-30" };
  const unb = normalizeUnbilled(unbilledFx(45000, "SUPERMERCADO JUMBO*", "10/10/2026")).rows.NAC;
  const billed = normalizeBilledNacional(fx("tc1111-nacional-2026-10-25.json")).rows.filter(
    (r) => r.glosa === "SUPERMERCADO JUMBO",
  );
  const merged = mergeCardMovements(unb, billed, range);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].description, "SUPERMERCADO JUMBO");
});

test("selectBillingPeriods elige los periodos que cruzan el rango", () => {
  const dates = ["2026-10-25", "2026-09-25", "2026-08-25"];
  assert.deepEqual(selectBillingPeriods(dates, RANGE), ["2026-10-25"]);
  assert.deepEqual(selectBillingPeriods(dates, { from: "2026-09-20", to: "2026-10-31" }), [
    "2026-09-25",
    "2026-10-25",
  ]);
  assert.deepEqual(selectBillingPeriods(dates, { from: "2026-10-26", to: "2026-10-31" }), []);
});

test("decimalToMinor respeta los decimales de la moneda", () => {
  assert.equal(decimalToMinor(12.34, "USD"), BigInt(1234));
  assert.equal(decimalToMinor(-20, "USD"), BigInt(-2000));
  assert.equal(decimalToMinor(12990, "CLP"), BigInt(12990));
  assert.throws(() => decimalToMinor("9.999", "USD"), BankSyncError);
});

test("classifyLoginPage clasifica la página de login", () => {
  const base = { url: "https://login.portales.bancochile.cl/login", text: "", hasRutInput: false, hasCaptcha: false, frameUrls: [] as string[] };
  assert.equal(
    classifyLoginPage({
      ...base,
      url: "https://portalpersonas.bancochile.cl/mibancochile-web/front/persona/index.html#/home",
    }),
    "home",
  );
  assert.equal(classifyLoginPage({ ...base, text: "Tu clave se encuentra bloqueada" }), "blocked");
  assert.equal(classifyLoginPage({ ...base, text: "RUT o clave incorrectos" }), "auth");
  assert.equal(
    classifyLoginPage({ ...base, text: "Aprueba el ingreso con Mi Pass en tu celular" }),
    "second_factor",
  );
  assert.equal(classifyLoginPage({ ...base, hasCaptcha: true }), "captcha");
  assert.equal(classifyLoginPage({ ...base, text: "Estamos en mantención" }), "maintenance");
  assert.equal(classifyLoginPage({ ...base, hasRutInput: true, text: "Ingresa" }), "login_form");
  assert.equal(classifyLoginPage(base), "unknown");
  const incapsulaUrl = "https://login.portales.bancochile.cl/_Incapsula_Resource?SWUDNSAI=1";
  assert.equal(
    classifyLoginPage({ ...base, text: "Request unsuccessful. Incapsula incident ID: 000-000" }),
    "antibot",
  );
  assert.equal(classifyLoginPage({ ...base, frameUrls: [incapsulaUrl] }), "antibot");
  assert.equal(
    classifyLoginPage({
      ...base,
      frameUrls: [incapsulaUrl, "https://www.google.com/recaptcha/api2/anchor?x=1"],
    }),
    "captcha",
  );
  assert.equal(
    classifyLoginPage({
      ...base,
      frameUrls: [incapsulaUrl],
      text: "Additional security check is required",
    }),
    "captcha",
  );
  assert.equal(
    classifyLoginPage({
      ...base,
      url: "https://portalpersonas.bancochile.cl/mibancochile-web/front/persona/index.html#/home",
      frameUrls: [incapsulaUrl],
    }),
    "home",
  );
});

test("classifyChallenge distingue captcha de bloqueo Incapsula", () => {
  const b = { text: "", frameUrls: [] as string[], hasCaptcha: false };
  assert.equal(classifyChallenge({ ...b, text: "Ingresa tu RUT" }), null);
  assert.equal(classifyChallenge({ ...b, hasCaptcha: true }), "captcha");
  assert.equal(classifyChallenge({ ...b, text: "No soy un robot" }), "captcha");
  assert.equal(
    classifyChallenge({ ...b, frameUrls: ["https://x.cl/_Incapsula_Resource?a=1"] }),
    "antibot",
  );
});

test("errores de captcha y antibot de Banco de Chile", () => {
  const a = bchAntibotError(false);
  assert.equal(a.code, "antibot");
  assert.ok(a.message.includes("--headful"));
  assert.ok(bchAntibotError(true).message.includes("incluso con ventana"));
  assert.equal(bchCaptchaHeadlessError().code, "captcha");
  assert.equal(exitCodeFor(bchCaptchaHeadlessError()), 13);
  assert.equal(exitCodeFor(a), 15);
});

test("scrubForCapture quita ids, glosas adicionales y PII de contrapartes", () => {
  const cartola = JSON.stringify(scrubForCapture(fx("cartola-p1.json")));
  assert.ok(!cartola.includes("infoDataGlosaAdicional"));
  assert.ok(!cartola.includes("WISE CHILE SPA"));
  assert.ok(cartola.includes("Nombre Origen: [redactado]"));
  assert.ok(cartola.includes("Banco: JP MORGAN"));
  const nac = JSON.stringify(scrubForCapture(fx("tc1111-nacional-2026-10-25.json")));
  assert.ok(!nac.includes("idMovimiento"));
  assert.ok(!nac.includes("idComprobante"));
  const productos = JSON.stringify(scrubForCapture(fx("productos.json")));
  assert.ok(!productos.includes("12345671"));
  assert.ok(!productos.includes("PEREZ SOTO"));
});

test("parseCartolaAvailable lee saldoDisponible o devuelve null", () => {
  assert.equal(parseCartolaAvailable(fx("cartola-p1.json")), BigInt(1000000));
  assert.equal(parseCartolaAvailable({ movimientos: [], saldoDisponible: "-5000" }), BigInt(-5000));
  assert.equal(parseCartolaAvailable({ movimientos: [] }), null);
  assert.equal(parseCartolaAvailable({ movimientos: [], saldoDisponible: "1.000" }), null);
});
