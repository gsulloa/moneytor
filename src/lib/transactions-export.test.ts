import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMinorPlain } from "./money.ts";
import {
  buildTransactionsCsv,
  csvField,
  csvTextField,
  currentMonthToDateRange,
  exportFileName,
  exportHref,
  parseExportRange,
  previousMonthRange,
  signedAmountMinor,
  type ExportRow,
} from "./transactions-export.ts";

test("signedAmountMinor", () => {
  assert.equal(signedAmountMinor("expense", null, 1000), -1000);
  assert.equal(signedAmountMinor("income", null, 1000), 1000);
  assert.equal(signedAmountMinor("transfer", "out", 1000), -1000);
  assert.equal(signedAmountMinor("transfer", "in", 1000), 1000);
  assert.throws(() => signedAmountMinor("transfer", null, 1000));
});

test("formatMinorPlain", () => {
  assert.equal(formatMinorPlain(-12500, "CLP"), "-12500");
  assert.equal(formatMinorPlain(1250, "USD"), "12.50");
  assert.equal(formatMinorPlain(5, "USD"), "0.05");
  assert.equal(formatMinorPlain(-100050, "EUR"), "-1000.50");
  assert.equal(formatMinorPlain(1234567, "CLP"), "1234567");
});

test("csvField", () => {
  assert.equal(csvField("a,b"), '"a,b"');
  assert.equal(csvField('di "hola"'), '"di ""hola"""');
  assert.equal(csvField("a\nb"), '"a\nb"');
  assert.equal(csvField("simple"), "simple");
});

test("csvTextField", () => {
  assert.equal(csvTextField("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(csvTextField("-compra"), "'-compra");
  assert.equal(csvTextField("@x"), "'@x");
  assert.equal(csvTextField(null), "");
  assert.equal(csvTextField("normal"), "normal");
});

test("previousMonthRange", () => {
  assert.deepEqual(previousMonthRange("2026-01-15"), { start: "2025-12-01", end: "2025-12-31" });
  assert.deepEqual(previousMonthRange("2026-03-31"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(previousMonthRange("2024-03-05"), { start: "2024-02-01", end: "2024-02-29" });
});

test("currentMonthToDateRange", () => {
  assert.deepEqual(currentMonthToDateRange("2026-11-12"), {
    start: "2026-11-01",
    end: "2026-11-12",
  });
});

test("parseExportRange", () => {
  assert.deepEqual(parseExportRange("2026-10-01", "2026-10-31"), {
    ok: true,
    range: { start: "2026-10-01", end: "2026-10-31" },
  });
  assert.equal(parseExportRange("2026-02-30", "2026-03-01").ok, false);
  assert.equal(parseExportRange(null, "2026-03-01").ok, false);
  assert.equal(parseExportRange("2026-03-02", "2026-03-01").ok, false);
  assert.equal(parseExportRange("2025-01-01", "2026-01-02").ok, false);
  assert.equal(parseExportRange("2025-01-01", "2026-01-01").ok, true);
});

test("buildTransactionsCsv", () => {
  const rows: ExportRow[] = [
    {
      occurredAt: "2026-10-03",
      accountName: "Banco",
      currency: "CLP",
      type: "expense",
      transferDirection: null,
      amountMinor: 12500,
      categoryName: "Supermercado",
      note: "Lider",
    },
    {
      occurredAt: "2026-10-04",
      accountName: "Wise",
      currency: "USD",
      type: "income",
      transferDirection: null,
      amountMinor: 1250,
      categoryName: null,
      note: 'Pago, "extra"',
    },
    {
      occurredAt: "2026-10-05",
      accountName: "Banco",
      currency: "CLP",
      type: "transfer",
      transferDirection: "out",
      amountMinor: 5000,
      categoryName: null,
      note: null,
    },
    {
      occurredAt: "2026-10-05",
      accountName: "Efectivo",
      currency: "CLP",
      type: "transfer",
      transferDirection: "in",
      amountMinor: 5000,
      categoryName: "Algo",
      note: null,
    },
  ];
  const csv = buildTransactionsCsv(rows);
  assert.ok(csv.startsWith("﻿"));
  const lines = csv.slice(1).split("\r\n");
  assert.deepEqual(lines, [
    "Fecha,Cuenta,Tipo,Monto,Moneda,Categoría,Nota",
    "2026-10-03,Banco,Gasto,-12500,CLP,Supermercado,Lider",
    '2026-10-04,Wise,Ingreso,12.50,USD,,"Pago, ""extra"""',
    "2026-10-05,Banco,Transferencia (salida),-5000,CLP,,",
    "2026-10-05,Efectivo,Transferencia (entrada),5000,CLP,,",
  ]);
});

test("exportFileName y exportHref", () => {
  const range = { start: "2026-10-01", end: "2026-10-31" };
  assert.equal(exportFileName(range), "moneytor-movimientos-2026-10-01_2026-10-31.csv");
  assert.equal(exportHref(range), "/movimientos/exportar?desde=2026-10-01&hasta=2026-10-31");
});
