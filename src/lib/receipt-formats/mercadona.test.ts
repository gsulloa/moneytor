import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDescription } from "../sync-engine/text.ts";
import { RECEIPT_FORMATS, getReceiptFormat } from "./index.ts";
import { FIXTURE_SECRETS, FIXTURE_TODAY, mercadonaRows } from "./mercadona.fixture.ts";
import type { FixtureOptions, FixtureProductRow } from "./mercadona.fixture.ts";
import { mercadona } from "./mercadona.ts";
import type { ReceiptRow } from "./types.ts";

function okParse(rows: ReceiptRow[], today = FIXTURE_TODAY) {
  const r = mercadona.parse(rows, today);
  assert.ok(r.ok, r.ok ? "" : r.errors.join(" | "));
  return r.receipt;
}

function errParse(rows: ReceiptRow[], today = FIXTURE_TODAY) {
  const r = mercadona.parse(rows, today);
  assert.ok(!r.ok, "se esperaba un error");
  return r.errors;
}

function noSecrets(errors: string[]) {
  const s = errors.join("\n");
  for (const secret of FIXTURE_SECRETS) assert.ok(!s.includes(secret), secret);
}

const LAYOUTS = ["columns", "text"] as const;

function single(
  products: FixtureProductRow[],
  total: string,
  vat: [string, string, string, string],
  layout: "columns" | "text" = "columns",
): FixtureOptions {
  return {
    layout,
    products,
    total,
    vatRows: [vat],
    vatTotal: [vat[1], vat[2], vat[3]],
  };
}

test("ticket de 3 líneas válido", () => {
  const r = okParse(mercadonaRows());
  assert.equal(r.merchant, "mercadona");
  assert.equal(r.currency, "EUR");
  assert.equal(r.purchasedOn, "2026-01-02");
  assert.equal(r.purchasedTime, "18:30");
  assert.equal(r.externalId, "0000-000-000000");
  assert.equal(r.storeCode, "0000");
  assert.equal(r.totalMinor, 539);
  assert.equal(r.paymentMethod, "card");
  assert.equal(r.items.length, 3);
  assert.deepEqual(
    r.items.map((i) => i.lineNo),
    [1, 2, 3],
  );
  assert.deepEqual(
    r.items.map((i) => i.totalMinor),
    [95, 145, 299],
  );
  assert.deepEqual(
    r.items.map((i) => i.productKey),
    ["LECHE ENTERA 1L", "PAN DE MOLDE 500 GR", "PATATAS 2 KG"],
  );
  for (const i of r.items) {
    assert.equal(i.quantity, 1);
    assert.equal(i.unitPriceMinor, null);
    assert.equal(i.weightG, null);
    assert.equal(i.vatRateBp, null);
  }
});

test("mismo ticket por texto (sin columnas)", () => {
  assert.deepEqual(okParse(mercadonaRows({ layout: "text" })), okParse(mercadonaRows()));
});

test("un solo tipo de IVA y varias unidades con P. Unit", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [{ qty: "2", desc: "YOGUR NATURAL X6", unit: "1,23", amount: "2,46" }],
          "2,46",
          ["10", "2,24", "0,22", "2,46"],
          layout,
        ),
      ),
    );
    assert.equal(r.items[0].quantity, 2);
    assert.equal(r.items[0].unitPriceMinor, 123);
    assert.equal(r.items[0].totalMinor, 246);
    assert.equal(r.items[0].vatRateBp, 1000);
  }
});

test("P. Unit que no cuadra", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows(
        single(
          [{ qty: "2", desc: "YOGUR NATURAL X6", unit: "1,23", amount: "2,45" }],
          "2,45",
          ["10", "2,23", "0,22", "2,45"],
          layout,
        ),
      ),
    );
    assert.ok(errors.some((e) => e.includes("precio unitario")));
  }
});

test("descripción que empieza con número", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [{ qty: "1", desc: "24 HUEVOS CLASE M", amount: "2,10" }],
          "2,10",
          ["4", "2,02", "0,08", "2,10"],
          layout,
        ),
      ),
    );
    assert.equal(r.items[0].quantity, 1);
    assert.equal(r.items[0].description, "24 HUEVOS CLASE M");
    assert.equal(r.items[0].vatRateBp, 400);
  }
});

test("granel", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [
            { qty: "1", desc: "PLATANO" },
            { weight: "0,532", perKg: "2,99", amount: "1,59" },
          ],
          "1,59",
          ["4", "1,53", "0,06", "1,59"],
          layout,
        ),
      ),
    );
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].quantity, 1);
    assert.equal(r.items[0].weightG, 532);
    assert.equal(r.items[0].unitPriceMinor, 299);
    assert.equal(r.items[0].totalMinor, 159);

    const errors = errParse(
      mercadonaRows(
        single(
          [
            { qty: "1", desc: "PLATANO" },
            { weight: "0,532", perKg: "3,99", amount: "1,59" },
          ],
          "1,59",
          ["4", "1,53", "0,06", "1,59"],
          layout,
        ),
      ),
    );
    assert.ok(errors.some((e) => e.includes("peso")));
  }
});

test("totales que no cuadran", () => {
  const errors = errParse(mercadonaRows({ total: "5,40", paid: "5,39" }));
  assert.ok(errors.some((e) => e.includes("no cuadra")));
  noSecrets(errors);
});

test("falta FACTURA SIMPLIFICADA o la tabla de IVA", () => {
  assert.deepEqual(errParse(mercadonaRows({ omit: ["factura"] })), ["Falta FACTURA SIMPLIFICADA."]);
  assert.ok(errParse(mercadonaRows({ omit: ["vat"] })).some((e) => e.includes("tabla de IVA")));
});

test("fila desconocida en productos", () => {
  const errors = errParse(mercadonaRows({ products: [...SAMPLE(), { raw: "CUPON AHORRO" }] }));
  assert.ok(errors.some((e) => e.includes("no reconocida")));
  noSecrets(errors);
});

test("descuento", () => {
  const errors = errParse(
    mercadonaRows({ products: [...SAMPLE(), { raw: "1 DESCUENTO LECHE -0,30" }] }),
  );
  assert.ok(errors.some((e) => e.includes("descuentos o devoluciones")));
  noSecrets(errors);
});

test("TELÉFONO partido en dos filas", () => {
  assert.deepEqual(okParse(mercadonaRows({ phoneSplit: true })), okParse(mercadonaRows()));
});

test("fecha futura", () => {
  const errors = errParse(mercadonaRows(), "2026-01-01");
  assert.ok(errors.some((e) => e.includes("futura")));
});

test("medio de pago", () => {
  assert.equal(okParse(mercadonaRows({ paymentLabel: "EFECTIVO" })).paymentMethod, "cash");
  assert.equal(okParse(mercadonaRows({ paymentLabel: "VALE" })).paymentMethod, "other");
});

test("€ pegado al importe", () => {
  const products: FixtureProductRow[] = [
    { qty: "1", desc: "LECHE ENTERA 1L", amount: "0,95€" },
    { qty: "1", desc: "PAN DE MOLDE 500 GR", amount: "1,45" },
    { qty: "1", desc: "PATATAS 2 KG.", amount: "2,99" },
  ];
  for (const layout of LAYOUTS) {
    assert.equal(okParse(mercadonaRows({ products, layout })).items[0].totalMinor, 95);
  }
});

test("privacidad: el resultado no filtra datos del ticket", () => {
  const r = okParse(mercadonaRows());
  const json = JSON.stringify(r);
  // La factura es el externalId (único campo permitido); el resto no debe aparecer.
  for (const secret of FIXTURE_SECRETS.filter((x) => x !== "0000-000-000000")) {
    assert.ok(!json.includes(secret), secret);
  }
  assert.equal(r.externalId, "0000-000-000000");
  assert.deepEqual(Object.keys(r).sort(), [
    "currency",
    "externalId",
    "items",
    "merchant",
    "paymentMethod",
    "purchasedOn",
    "purchasedTime",
    "storeCode",
    "totalMinor",
  ]);
  assert.deepEqual(Object.keys(r.items[0]).sort(), [
    "description",
    "lineNo",
    "productKey",
    "quantity",
    "totalMinor",
    "unitPriceMinor",
    "vatRateBp",
    "weightG",
  ]);
});

test("errores acotados a 5 más el resumen", () => {
  const raws: FixtureProductRow[] = Array.from({ length: 7 }, (_, i) => ({ raw: `RARO ${i}` }));
  const errors = errParse(mercadonaRows({ products: raws }));
  assert.ok(errors.length <= 6);
  assert.ok(errors[errors.length - 1].includes("errores más"));
  noSecrets(errors);
});

test("registro de formatos", () => {
  assert.equal(getReceiptFormat("mercadona"), mercadona);
  assert.equal(RECEIPT_FORMATS.mercadona.label, "Mercadona");
});

test("prefiltro del nombre del adjunto", () => {
  assert.ok(mercadona.attachmentNameRe.test("20260102 Mercadona 45,67 €.pdf"));
  assert.ok(mercadona.attachmentNameRe.test("20260102 Mercadona 1.234,56€.pdf"));
  assert.ok(!mercadona.attachmentNameRe.test("factura.pdf"));
  assert.ok(!mercadona.attachmentNameRe.test("20260102 Mercadona 45.67 €.pdf"));
});

test("glosa del banco", () => {
  assert.ok(
    mercadona.bankNoteRe.test(
      normalizeDescription("Transaccion Contactless En Mercadona Valencia"),
    ),
  );
  assert.ok(!mercadona.bankNoteRe.test(normalizeDescription("Compra en Lidl")));
});

function SAMPLE(): FixtureProductRow[] {
  return [
    { qty: "1", desc: "LECHE ENTERA 1L", amount: "0,95" },
    { qty: "1", desc: "PAN DE MOLDE 500 GR", amount: "1,45" },
    { qty: "1", desc: "PATATAS 2 KG.", amount: "2,99" },
  ];
}

test("guion dentro de la descripción no es un descuento", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [{ qty: "1", desc: "PACK 2-0,50", amount: "1,20" }],
          "1,20",
          ["10", "1,09", "0,11", "1,20"],
          layout,
        ),
      ),
    );
    assert.equal(r.items[0].description, "PACK 2-0,50");
    assert.equal(r.totalMinor, 120);
  }
});

test("descripción que termina en número decimal con Cnt. = 1", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [{ qty: "1", desc: "FANTA 0,33", amount: "1,20" }],
          "1,20",
          ["10", "1,09", "0,11", "1,20"],
          layout,
        ),
      ),
    );
    assert.equal(r.items[0].description, "FANTA 0,33");
    assert.equal(r.items[0].unitPriceMinor, null);
    assert.equal(r.items[0].quantity, 1);
  }
});

test("ticket en catalán válido", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(mercadonaRows({ lang: "ca", layout }));
    assert.equal(r.totalMinor, 539);
    assert.equal(r.paymentMethod, "card");
    assert.equal(r.items.length, 3);
    assert.equal(r.externalId, "0000-000-000000");
    assert.equal(r.purchasedOn, "2026-01-02");
  }
});

test("catalán: la cabecera de IVA con QUOTA se reconoce", () => {
  const rows = mercadonaRows({ lang: "ca" });
  assert.ok(rows.some((r) => r.text.startsWith("IVA BASE IMP. (€) QUOTA")));
  okParse(rows);
});

test("catalán: EFECTIU ⇒ cash", () => {
  const r = okParse(mercadonaRows({ lang: "ca", paymentLabel: "EFECTIU" }));
  assert.equal(r.paymentMethod, "cash");
});

test("catalán: TARGETA BANCÀRIA ⇒ card y la fila Import: no es el pago", () => {
  const r = okParse(mercadonaRows({ lang: "ca", paymentLabel: "TARGETA BANCÀRIA" }));
  assert.equal(r.paymentMethod, "card");
});

test("catalán: columna Import por coordenadas", () => {
  const r = okParse(
    mercadonaRows({
      ...single(
        [{ qty: "1", desc: "AIGUA 1,20", amount: "1,20" }],
        "1,20",
        ["10", "1,09", "0,11", "1,20"],
        "columns",
      ),
      lang: "ca",
    }),
  );
  assert.equal(r.items[0].description, "AIGUA 1,20");
});

test("catalán: varias unidades con P. Unit", () => {
  const r = okParse(
    mercadonaRows({
      ...single(
        [{ qty: "2", desc: "IOGURT NATURAL", unit: "1,23", amount: "2,46" }],
        "2,46",
        ["10", "2,24", "0,22", "2,46"],
        "columns",
      ),
      lang: "ca",
    }),
  );
  assert.equal(r.items[0].quantity, 2);
  assert.equal(r.items[0].unitPriceMinor, 123);
});

test("catalán: errores sin datos sensibles", () => {
  const errors = errParse(mercadonaRows({ lang: "ca", omit: ["total"] }));
  noSecrets(errors);
});

test("cabecera desconocida sigue fallando", () => {
  const errors = errParse(mercadonaRows({ lang: "ca", omit: ["header"] }));
  assert.ok(errors.join(" ").includes("Falta la cabecera de productos"));
});
