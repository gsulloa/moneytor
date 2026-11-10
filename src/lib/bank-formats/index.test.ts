import assert from "node:assert/strict";
import { test } from "node:test";
import { bankSheetSchema, detectBankFormat, toBankSheetPayload } from "./index.ts";
import { SAMPLE_ROWS, santanderSheet } from "./santander-es.fixture.ts";

test("detectBankFormat elige santander-es y su hoja", () => {
  const template = { name: "Plantilla", rows: [["Fecha", "Tipo", "Cuenta", "Monto"]] };
  const bank = santanderSheet(SAMPLE_ROWS);
  const found = detectBankFormat([template, bank]);
  assert.ok(found);
  assert.equal(found.format.id, "santander-es");
  assert.equal(found.sheet, bank);
  assert.equal(detectBankFormat([template]), null);
});

test("toBankSheetPayload normaliza celdas", () => {
  const wide = Array.from({ length: 25 }, (_, i) => i);
  const payload = toBankSheetPayload({
    name: "X",
    rows: [[new Date(Date.UTC(2026, 10, 3)), undefined, "a"], wide, [null, ""], []],
  });
  assert.deepEqual(payload.rows[0], ["2026-11-03", null, "a"]);
  assert.equal(payload.rows[1].length, 20);
  assert.equal(payload.rows.length, 2);
});

test("bankSheetSchema rechaza 21 columnas", () => {
  const ok = { name: null, rows: [Array.from({ length: 20 }, () => null)] };
  const bad = { name: null, rows: [Array.from({ length: 21 }, () => null)] };
  assert.ok(bankSheetSchema.safeParse(ok).success);
  assert.ok(!bankSheetSchema.safeParse(bad).success);
});
