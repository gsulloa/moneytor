import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { SAMPLE_ROWS, santanderSheet } from "./bank-formats/santander-es.fixture.ts";
import { santanderEs } from "./bank-formats/santander-es.ts";
import { workbookToSheets } from "./spreadsheet.ts";

function biff8(aoa: unknown[][], otherName = "Otra"): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Movimientos");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["a", "b"]]), otherName);
  return XLSX.write(wb, { bookType: "biff8", type: "array" }) as ArrayBuffer;
}

test("ida y vuelta BIFF8: hojas, detección y mismos externalId", () => {
  const original = santanderSheet(SAMPLE_ROWS);
  const sheets = workbookToSheets(XLSX, biff8(original.rows));
  assert.deepEqual(
    sheets.map((s) => s.name),
    ["Movimientos", "Otra"],
  );
  assert.ok(santanderEs.detect(sheets[0]));
  const a = santanderEs.parse(original);
  const b = santanderEs.parse(sheets[0]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(
    b.movements.map((m) => [m.date, m.amountMinor, m.direction, m.balanceMinor, m.externalId]),
    a.movements.map((m) => [m.date, m.amountMinor, m.direction, m.balanceMinor, m.externalId]),
  );
});

test("con la tabla desplazada el índice de columna sigue siendo absoluto", () => {
  const original = santanderSheet(SAMPLE_ROWS, { colOffset: 4 });
  const sheets = workbookToSheets(XLSX, biff8(original.rows));
  const d = santanderEs.detect(sheets[0]);
  assert.ok(d);
  assert.equal(d.firstCol, 2);
  assert.ok(santanderEs.parse(sheets[0]).ok);
});
