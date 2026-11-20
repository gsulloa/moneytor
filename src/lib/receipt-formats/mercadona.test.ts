import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDescription } from "../sync-engine/text.ts";
import { RECEIPT_FORMATS, getReceiptFormat } from "./index.ts";
import {
  FIXTURE_SECRETS,
  FIXTURE_TODAY,
  NO_VAT_TOTAL_ONE_RATE,
  NO_VAT_TOTAL_THREE_RATES,
  SAMPLE_PRODUCTS,
  mercadonaNoVatTotalRows,
  mercadonaRows,
} from "./mercadona.fixture.ts";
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

test("importe inválido incluye el texto de la fila", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows(
        single(
          [
            { qty: "1", desc: "BOLSA REGALO", amount: "0,00" },
            { qty: "1", desc: "LECHE ENTERA 1L", amount: "0,95" },
          ],
          "0,95",
          ["10", "0,86", "0,09", "0,95"],
          layout,
        ),
      ),
    );
    const e = errors.find((x) => x.startsWith("Fila 1 de productos: importe inválido («"));
    assert.ok(e, errors.join(" | "));
    assert.ok(e.includes("BOLSA REGALO"));
    noSecrets(errors);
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

const NO_CNT_VARIANTS = [
  { lang: "es", descHeaderX: 40 },
  { lang: "es", descHeaderX: 10 },
  { lang: "ca", descHeaderX: 40 },
  { lang: "ca", descHeaderX: 10 },
] as const;

function noCntParse(
  v: (typeof NO_CNT_VARIANTS)[number],
  layout: "columns" | "text",
  products: FixtureProductRow[],
  total: string,
  vat: [string, string, string, string],
) {
  return okParse(
    mercadonaRows({
      ...single(products, total, vat, layout),
      lang: v.lang,
      cnt: false,
      descHeaderX: v.descHeaderX,
    }),
  );
}

test("sin Cnt.: mismo resultado que con Cnt.", () => {
  for (const { lang, descHeaderX } of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      assert.deepEqual(
        okParse(mercadonaRows({ lang, layout, cnt: false, descHeaderX })),
        okParse(mercadonaRows({ lang, layout })),
      );
    }
  }
});

test("sin Cnt.: la cabecera se reconoce", () => {
  for (const { lang, descHeaderX } of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const rows = mercadonaRows({ lang, layout, cnt: false, descHeaderX });
      assert.ok(rows.some((r) => /^Descripci(ón|ó) P\. Unit/u.test(r.text)));
      assert.ok(!rows.some((r) => r.text.startsWith("Cnt.")));
      okParse(rows);
    }
  }
});

test("sin Cnt.: descripción que empieza con número", () => {
  for (const v of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const a = noCntParse(
        v,
        layout,
        [{ qty: "1", desc: "24 HUEVOS CLASE M", amount: "2,10" }],
        "2,10",
        ["4", "2,02", "0,08", "2,10"],
      );
      assert.equal(a.items[0].quantity, 1);
      assert.equal(a.items[0].description, "24 HUEVOS CLASE M");
      const b = noCntParse(
        v,
        layout,
        [{ qty: "2", desc: "24 HUEVOS CLASE M", unit: "2,10", amount: "4,20" }],
        "4,20",
        ["4", "4,04", "0,16", "4,20"],
      );
      assert.equal(b.items[0].quantity, 2);
      assert.equal(b.items[0].unitPriceMinor, 210);
      assert.equal(b.items[0].totalMinor, 420);
      assert.equal(b.items[0].description, "24 HUEVOS CLASE M");
    }
  }
});

test("sin Cnt.: varias unidades con P. Unit relleno", () => {
  for (const v of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const desc = v.lang === "ca" ? "LLET DESNATADA P" : "LECHE DESNATADA P";
      const r = noCntParse(
        v,
        layout,
        [{ qty: "6", desc, unit: "0,85", amount: "5,10" }],
        "5,10",
        ["4", "4,90", "0,20", "5,10"],
      );
      assert.equal(r.items[0].quantity, 6);
      assert.equal(r.items[0].unitPriceMinor, 85);
      assert.equal(r.items[0].totalMinor, 510);
    }
  }
});

test("sin Cnt.: P. Unit relleno con cantidad 1", () => {
  for (const v of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const r = noCntParse(
        v,
        layout,
        [{ qty: "1", desc: "FILETE PECHUGA", unit: "4,50", amount: "4,50" }],
        "4,50",
        ["10", "4,09", "0,41", "4,50"],
      );
      assert.equal(r.items[0].quantity, 1);
      assert.equal(r.items[0].unitPriceMinor, 450);
      assert.equal(r.items[0].totalMinor, 450);
    }
  }
});

test("sin Cnt.: columna de importe por coordenadas", () => {
  for (const v of NO_CNT_VARIANTS) {
    const desc = v.lang === "ca" ? "AIGUA 1,20" : "COLA ZERO 1,20";
    const r = noCntParse(
      v,
      "columns",
      [{ qty: "1", desc, amount: "1,20" }],
      "1,20",
      ["10", "1,09", "0,11", "1,20"],
    );
    assert.equal(r.items[0].description, desc);
    assert.equal(r.items[0].unitPriceMinor, null);
  }
});

test("sin Cnt.: granel", () => {
  for (const v of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const r = noCntParse(
        v,
        layout,
        [
          { qty: "1", desc: "PLATANO" },
          { weight: "0,532", perKg: "2,99", amount: "1,59" },
        ],
        "1,59",
        ["4", "1,53", "0,06", "1,59"],
      );
      assert.equal(r.items[0].weightG, 532);
      assert.equal(r.items[0].unitPriceMinor, 299);
    }
  }
});

test("sin Cnt.: fila desconocida sigue en review", () => {
  for (const { lang, descHeaderX } of NO_CNT_VARIANTS) {
    for (const layout of LAYOUTS) {
      const errors = errParse(
        mercadonaRows({
          layout,
          lang,
          cnt: false,
          descHeaderX,
          products: [...SAMPLE_PRODUCTS, { raw: "CUPON AHORRO" }],
        }),
      );
      assert.ok(errors.join(" ").includes("no reconocida"));
      noSecrets(errors);
    }
  }
});

test("IVA sin TOTAL: el fixture reproduce el final del ticket de #87", () => {
  const rows = mercadonaNoVatTotalRows({ ...NO_VAT_TOTAL_THREE_RATES });
  const xs = (r: ReceiptRow) => r.cells.map((c) => c.x);
  const find = (pred: (r: ReceiptRow) => boolean) => {
    const r = rows.find(pred);
    assert.ok(r, "fila no encontrada");
    return r;
  };
  assert.deepEqual(xs(find((r) => r.text === "IVA BASE IMPONIBLE (€) CUOTA (€)")), [100, 207, 444]);
  assert.deepEqual(xs(find((r) => r.text.startsWith("TOTAL (€)"))), [391, 529]);
  assert.deepEqual(xs(find((r) => r.text.startsWith("TARJETA BANCARIA"))), [281, 529]);
  assert.deepEqual(xs(find((r) => r.text.startsWith("4% "))), [104, 288, 476]);
  assert.deepEqual(xs(find((r) => r.text.startsWith("10% "))), [99, 288, 476]);
  assert.deepEqual(xs(find((r) => r.text.startsWith("21% "))), [99, 288, 476]);
  assert.deepEqual(xs(find((r) => r.text === "TOTAL 14,52 1,17")), [82, 283, 476]);
  assert.ok(rows.some((r) => r.text === "A0000000000000"));
  assert.ok(rows.some((r) => r.text.startsWith("TARJ BANCARIA:")));
  assert.ok(!rows.some((r) => r.text.startsWith("Cnt.")));
});

test("IVA sin TOTAL: un tipo de IVA", () => {
  const r = okParse(mercadonaNoVatTotalRows());
  assert.equal(r.totalMinor, 690);
  assert.equal(r.paymentMethod, "card");
  assert.equal(r.items.length, 2);
  assert.deepEqual(
    r.items.map((i) => i.totalMinor),
    [450, 240],
  );
  assert.equal(r.items[1].quantity, 2);
  assert.equal(r.items[1].unitPriceMinor, 120);
  assert.ok(r.items.every((i) => i.vatRateBp === 1000));
  assert.equal(r.externalId, "0000-000-000000");
  assert.equal(r.purchasedOn, "2026-01-02");
  assert.equal(r.purchasedTime, "18:30");
});

test("IVA sin TOTAL: tres tipos de IVA", () => {
  const r = okParse(mercadonaNoVatTotalRows({ ...NO_VAT_TOTAL_THREE_RATES }));
  assert.equal(r.totalMinor, 1569);
  assert.equal(r.items.length, 5);
  assert.deepEqual(
    r.items.map((i) => i.totalMinor),
    [510, 210, 159, 450, 240],
  );
  assert.equal(r.items[1].description, "24 HUEVOS CLASE M");
  assert.equal(r.items[1].quantity, 1);
  assert.equal(r.items[2].weightG, 532);
  assert.equal(r.items[2].unitPriceMinor, 299);
  assert.ok(r.items.every((i) => i.vatRateBp === null));
});

test("IVA sin TOTAL: TARJ. con punto y AID en la misma fila dan el mismo resultado", () => {
  for (const p of [NO_VAT_TOTAL_ONE_RATE, NO_VAT_TOTAL_THREE_RATES]) {
    assert.deepEqual(
      okParse(mercadonaNoVatTotalRows({ ...p })),
      okParse(mercadonaNoVatTotalRows({ ...p, cardLabel: "TARJ. BANCARIA:", aidSplit: false })),
    );
  }
});

test("IVA sin TOTAL: total de IVA que no cuadra", () => {
  const errors = errParse(mercadonaNoVatTotalRows({ vatTotal: ["6,27", "0,62"] }));
  assert.ok(errors.some((e) => e.includes("tabla de IVA no cuadra")));
  noSecrets(errors);
});

test("IVA sin TOTAL: cabecera con TOTAL y filas de 3 valores sigue fallando", () => {
  assert.deepEqual(errParse(mercadonaNoVatTotalRows({ vatHeaderTotalCol: true })), [
    "Tabla de IVA no reconocida.",
  ]);
});

test("IVA sin TOTAL: la plantilla de 4 columnas sigue exigiendo 4 valores", () => {
  const rows = mercadonaRows();
  const i = rows.findIndex((r) => r.text === "4% 2,36 0,09 2,45");
  assert.ok(i >= 0);
  rows[i] = { y: rows[i].y, cells: [{ x: 10, text: "4% 2,36 0,09" }], text: "4% 2,36 0,09" };
  assert.deepEqual(errParse(rows), ["Tabla de IVA no reconocida."]);
});

test("IVA sin TOTAL: privacidad", () => {
  const r = okParse(mercadonaNoVatTotalRows({ ...NO_VAT_TOTAL_THREE_RATES }));
  const json = JSON.stringify(r);
  for (const secret of FIXTURE_SECRETS.filter((x) => x !== "0000-000-000000")) {
    assert.ok(!json.includes(secret), secret);
  }
});

test("IVA sin TOTAL: fila desconocida en productos sigue en review", () => {
  const errors = errParse(
    mercadonaNoVatTotalRows({
      products: [...NO_VAT_TOTAL_ONE_RATE.products, { raw: "CUPON AHORRO" }],
    }),
  );
  assert.ok(errors.some((e) => e.includes("no reconocida")));
  noSecrets(errors);
});

const PARKING: FixtureProductRow = { qty: "1", desc: "PARKING", amount: "0,00" };
const PARKING_TIMES: FixtureProductRow = { raw: "ENTRADA 15:33 SALIDA 15:44" };

test("estacionamiento: PARKING 0,00 y ENTRADA/SALIDA se omiten", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows({ layout, products: [...SAMPLE_PRODUCTS, PARKING, PARKING_TIMES] }),
    );
    assert.equal(r.totalMinor, 539);
    assert.equal(r.items.length, 3);
    assert.deepEqual(
      r.items.map((it) => it.lineNo),
      [1, 2, 3],
    );
    assert.ok(r.items.every((it) => it.productKey !== "PARKING"));
    assert.deepEqual(
      r.items.map((it) => it.description),
      ["LECHE ENTERA 1L", "PAN DE MOLDE 500 GR", "PATATAS 2 KG."],
    );
  }
});

test("estacionamiento al principio del ticket", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows({ layout, products: [PARKING, PARKING_TIMES, ...SAMPLE_PRODUCTS] }),
    );
    assert.equal(r.items.length, 3);
    assert.deepEqual(
      r.items.map((it) => it.lineNo),
      [1, 2, 3],
    );
    assert.equal(r.items[0].description, "LECHE ENTERA 1L");
  }
});

test("estacionamiento sin fila de horas", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(mercadonaRows({ layout, products: [...SAMPLE_PRODUCTS, PARKING] }));
    assert.equal(r.items.length, 3);
  }
});

test("catalán: PARKING con ENTRADA/SORTIDA", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows({
        lang: "ca",
        layout,
        products: [...SAMPLE_PRODUCTS, PARKING, { raw: "ENTRADA 09:05 SORTIDA 10:40" }],
      }),
    );
    assert.equal(r.totalMinor, 539);
    assert.equal(r.items.length, 3);
  }
});

test("catalán: APARCAMENT 0,00", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows({
        lang: "ca",
        layout,
        products: [
          ...SAMPLE_PRODUCTS,
          { qty: "1", desc: "APARCAMENT", amount: "0,00" },
          { raw: "ENTRADA 9:05 SORTIDA 10:40" },
        ],
      }),
    );
    assert.equal(r.items.length, 3);
  }
});

test("sin Cnt.: estacionamiento", () => {
  const r = okParse(
    mercadonaRows({ cnt: false, products: [...SAMPLE_PRODUCTS, PARKING, PARKING_TIMES] }),
  );
  assert.equal(r.items.length, 3);
  assert.equal(r.totalMinor, 539);
});

test("IVA sin TOTAL: estacionamiento", () => {
  const r = okParse(
    mercadonaNoVatTotalRows({
      products: [...NO_VAT_TOTAL_ONE_RATE.products, PARKING, PARKING_TIMES],
    }),
  );
  assert.equal(r.items.length, NO_VAT_TOTAL_ONE_RATE.products.length);
  assert.equal(r.totalMinor, 690);
});

test("P. Unit 0,00 en la fila de estacionamiento", () => {
  const r = okParse(
    mercadonaRows({
      layout: "text",
      products: [
        ...SAMPLE_PRODUCTS,
        { qty: "1", desc: "PARKING", unit: "0,00", amount: "0,00" },
        PARKING_TIMES,
      ],
    }),
  );
  assert.equal(r.items.length, 3);
});

test("PARKING de pago se guarda como producto", () => {
  for (const layout of LAYOUTS) {
    const r = okParse(
      mercadonaRows(
        single(
          [...SAMPLE_PRODUCTS, { qty: "1", desc: "PARKING", amount: "1,50" }],
          "6,89",
          ["10", "6,26", "0,63", "6,89"],
          layout,
        ),
      ),
    );
    assert.equal(r.items.length, 4);
    assert.equal(r.items[3].productKey, "PARKING");
    assert.equal(r.items[3].totalMinor, 150);
  }
});

test("ENTRADA/SALIDA sin PARKING antes sigue sin reconocerse", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(mercadonaRows({ layout, products: [...SAMPLE_PRODUCTS, PARKING_TIMES] }));
    assert.ok(
      errors.some((e) =>
        e.startsWith("Fila 4 de productos no reconocida («ENTRADA 15:33 SALIDA 15:44"),
      ),
    );
    noSecrets(errors);
  }
});

test("ENTRADA/SALIDA separada del PARKING por un producto sigue sin reconocerse", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows({ layout, products: [PARKING, ...SAMPLE_PRODUCTS, PARKING_TIMES] }),
    );
    assert.ok(errors.some((e) => e.startsWith("Fila 5 de productos no reconocida («ENTRADA")));
    noSecrets(errors);
  }
});

test("fila de horas malformada tras PARKING sigue sin reconocerse", () => {
  const raws = [
    "ENTRADA 25:10 SALIDA 15:44",
    "ENTRADA 15:33 SALIDA 15:60",
    "ENTRADA 15:33",
    "ENTRADA 1533 SALIDA 1544",
    "ENTRADA 15:33 SALIDA 15:44 X",
    "entrada 15:33 salida 15:44",
    "ENTRADA 15:33 SALIDO 15:44",
  ];
  for (const raw of raws) {
    for (const layout of LAYOUTS) {
      const errors = errParse(
        mercadonaRows({ layout, products: [...SAMPLE_PRODUCTS, PARKING, { raw }] }),
      );
      assert.ok(
        errors.some((e) => e.startsWith("Fila 5 de productos no reconocida («")),
        raw,
      );
      noSecrets(errors);
    }
  }
});

test("dos filas de horas tras un PARKING: la segunda no se reconoce", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows({
        layout,
        products: [...SAMPLE_PRODUCTS, PARKING, PARKING_TIMES, PARKING_TIMES],
      }),
    );
    assert.ok(errors.some((e) => e.startsWith("Fila 6 de productos no reconocida («ENTRADA")));
    noSecrets(errors);
  }
});

test("0,00 en otro producto sigue siendo importe inválido", () => {
  for (const layout of LAYOUTS) {
    for (const desc of ["PARKING GRATIS", "BOLSA"]) {
      const errors = errParse(
        mercadonaRows({
          layout,
          products: [...SAMPLE_PRODUCTS, { qty: "1", desc, amount: "0,00" }],
        }),
      );
      assert.ok(errors.some((e) => e.startsWith("Fila 4 de productos: importe inválido («")));
      noSecrets(errors);
    }
  }
});

test("PARKING 0,00 con cantidad 2 sigue siendo inválido", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows({
        layout,
        products: [...SAMPLE_PRODUCTS, { qty: "2", desc: "PARKING", amount: "0,00" }],
      }),
    );
    assert.ok(errors.some((e) => e.startsWith("Fila 4 de productos: importe inválido («")));
    noSecrets(errors);
  }
});

test("PARKING con importe no numérico sigue fallando", () => {
  for (const layout of LAYOUTS) {
    const errors = errParse(
      mercadonaRows({
        layout,
        products: [...SAMPLE_PRODUCTS, { qty: "1", desc: "PARKING", amount: "0,0X" }],
      }),
    );
    assert.ok(errors.some((e) => e.includes("Fila 4 de productos")));
    noSecrets(errors);
  }
});
