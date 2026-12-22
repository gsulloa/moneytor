import assert from "node:assert/strict";
import { test } from "node:test";
import { glosaKey, holderNameMatches, looksLikeWise, merchantName, sameGlosa } from "./text.ts";

const CASES: [string, string | null][] = [
  ["COMPRA NACIONAL JUMBO LAS CONDES 0012345", "JUMBO"],
  ["TRANSACCION CONTACTLESS EN JUMBO, SANTIAGO", "JUMBO"],
  ["JUMBO PROVIDENCIA", "JUMBO"],
  ["PAGO EN MERCADONA VALENCIA", "MERCADONA"],
  ["PAGO MOVIL EN MERCADONA, VALENCIA, TARJ. :*123456", "MERCADONA"],
  ["MERPAGO*CAFETERIA LUNA", "CAFETERIA LUNA"],
  ["SUMUP *PANADERIA SOL 4421", "PANADERIA SOL"],
  ["SUMUP * PANADERIA SOL", "PANADERIA SOL"],
  ["PAYPAL * SPOTIFY", "SPOTIFY"],
  ["PAYPAL *TIENDAXYZ 402935", "TIENDAXYZ"],
  ["COMPRA MERPAGO*TIENDA NUBE", "TIENDA NUBE"],
  ["GOOGLE *YOUTUBE PREMIUM", "YOUTUBE PREMIUM"],
  ["UBER *EATS 8123 SANTIAGO CL", "UBER EATS"],
  ["UBER *TRIP 4471", "UBER TRIP"],
  ["COMPRA FALABELLA.COM CUOTA 2/6", "FALABELLA"],
  ["STARBUCKS COFFEE S.A.", "STARBUCKS COFFEE"],
  ["Café Ñandú", "CAFE NANDU"],
  ["TRANSFERENCIA A JUAN PEREZ", "TRANSFERENCIA A JUAN PEREZ"],
  ["PAGO TARJETA CMR", "PAGO TARJETA CMR"],
  ["SANTIAGO", "SANTIAGO"],
  ["COMPRA", null],
  ["123 456", null],
  ["", null],
  ["COMPRA 0012345", null],
];

for (const [input, expected] of CASES) {
  test(`merchantName(${JSON.stringify(input)})`, () => {
    assert.equal(merchantName(input), expected);
  });
}

test("conserva la diferencia entre UBER EATS y UBER TRIP", () => {
  assert.notEqual(merchantName("UBER *EATS 8123"), merchantName("UBER *TRIP 4471"));
});

test("es idempotente", () => {
  for (const [input] of CASES) {
    const r = merchantName(input);
    if (r === null) continue;
    assert.equal(merchantName(r), r, input);
  }
});

test("sameGlosa ignora acentos, mayúsculas y puntuación", () => {
  assert.equal(sameGlosa("Café  Bar, Centro.", "CAFE BAR CENTRO"), true);
  assert.equal(glosaKey(null), "");
});

test("sameGlosa: vacía nunca coincide", () => {
  assert.equal(sameGlosa("", ""), false);
  assert.equal(sameGlosa(null, "ALGO"), false);
});

test("sameGlosa: prefijo de 16+ caracteres coincide, uno corto no", () => {
  assert.equal(sameGlosa("SUPERMERCADO CENTRAL", "SUPERMERCADO CENTRAL SUCURSAL 12"), true);
  assert.equal(sameGlosa("BAR", "BAR CENTRAL"), false);
  assert.equal(sameGlosa("TIENDA UNO", "FARMACIA DOS"), false);
});

test("looksLikeWise: solo como palabra", () => {
  assert.equal(looksLikeWise("TRANSFERENCIA INMEDIATA DE WISE EUROPE SA"), true);
  assert.equal(looksLikeWise("Transferencia de wise, concepto x"), true);
  assert.equal(looksLikeWise("TRANSFERENCIA DE WISEMAN"), false);
  assert.equal(looksLikeWise("COMPRA SUPERMERCADO"), false);
});

test("holderNameMatches: nombres inventados", () => {
  assert.equal(holderNameMatches("Juana Pérez Soto", "JUANA PEREZ SOTO"), true);
  assert.equal(holderNameMatches("Juana Pérez Soto", "JUANA PEREZ"), true);
  assert.equal(holderNameMatches("Juana Pérez Soto", "JUAN EJEMPLO"), false);
  assert.equal(holderNameMatches("Juana", "JUANA PEREZ"), false);
});
