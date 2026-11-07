import assert from "node:assert/strict";
import { test } from "node:test";
import { readSheet } from "read-excel-file/universal";
import writeXlsxFile from "write-excel-file/node";
import { normalizeRawRow, parseImportMatrix, type CellValue, type ImportAccountRef } from "./import.ts";
import { buildTemplateSheets } from "./import-template.ts";

const accounts: ImportAccountRef[] = [
  { id: "x1", name: "Banco Estado", currency: "CLP", archived: false },
  { id: "x2", name: "Cuenta Euros", currency: "EUR", archived: false },
];

async function roundTrip(buffer: Uint8Array) {
  const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  // Los tipos de la librería declaran un CellValue más ancho que el real.
  return (await readSheet(ab)) as unknown as CellValue[][];
}

test("plantilla xlsx: write -> read -> parser", async () => {
  const buffer = await writeXlsxFile(buildTemplateSheets()).toBuffer();
  const matrix = await roundTrip(buffer);
  const parsed = parseImportMatrix(matrix);
  assert.deepEqual(parsed.fileErrors, []);
  assert.equal(parsed.rows.length, 3);
  assert.ok(parsed.rows[0].cells.date instanceof Date);
  const norm = parsed.rows.map((r) => normalizeRawRow(r, accounts));
  for (const r of norm) assert.deepEqual(r.errors, []);
  assert.equal(norm[0].payload?.date, "2026-11-05");
  assert.equal(norm[2].payload?.amountInMinor, 1350);
});

test("xlsx ad hoc: fecha serial y monto como texto", async () => {
  const buffer = await writeXlsxFile([
    ["Fecha", "Tipo", "Cuenta", "Categoría", "Monto"],
    [46000, "Gasto", "Banco Estado", "Comida", "12.990"],
  ]).toBuffer();
  const parsed = parseImportMatrix(await roundTrip(buffer));
  assert.deepEqual(parsed.fileErrors, []);
  const n = normalizeRawRow(parsed.rows[0], accounts);
  assert.deepEqual(n.errors, []);
  assert.equal(n.payload?.date, "2025-12-09");
  assert.equal(n.payload?.amountMinor, 12990);
});
