// Hoja SINTÉTICA con la estructura de la exportación «Movimientos» de Santander España.
// Datos ficticios (IBAN, titular y conceptos inventados): solo para tests y verificación local.
import type { CellValue } from "../import.ts";
import type { ImportSheet } from "./types.ts";

export type FixtureRow = {
  op: string;
  valor?: string;
  concepto: string;
  importe: number | string | null;
  saldo: number | null;
};

export const FIXTURE_IBAN = "ES00 0000 0000 0000 0000 4242";

export const SAMPLE_ROWS: FixtureRow[] = [
  { op: "03/11/2026", concepto: "Domiciliacion Impuesto Irpf", importe: -1800.00, saldo: 1200.34 },
  {
    op: "04/11/2026",
    concepto: "Transferencia Inmediata De Persona Ficticia, Concepto Cena",
    importe: 24.95,
    saldo: 1225.29,
  },
  {
    op: "05/11/2026",
    concepto: "Transaccion Contactless En Comercio Ficticio, Valencia Es, Tarj. :*000000",
    importe: -50,
    saldo: 1175.29,
  },
  {
    op: "06/11/2026",
    concepto: "Transferencia Inmediata De Wise Europe Sa, Concepto Envio",
    importe: 1700,
    saldo: 2875.29,
  },
  {
    op: "06/11/2026",
    concepto: "Recibo Tgss. Cotizacion R.e.autonomos",
    importe: -300.5,
    saldo: 2574.79,
  },
  { op: "07/11/2026", concepto: "Pago Movil En Kiosco Ficticio", importe: -12, saldo: 2562.79 },
  { op: "07/11/2026", concepto: "Pago Movil En Kiosco Ficticio", importe: -12, saldo: 2562.79 },
  { op: "08/11/2026", concepto: "Compra Libreria Ficticia", importe: -9.99, saldo: 2552.8 },
];

function line(offset: number, cells: CellValue[]): CellValue[] {
  const row: CellValue[] = new Array(offset).fill(null);
  return row.concat(cells);
}

export function santanderSheet(
  rows: FixtureRow[],
  opts?: { colOffset?: number; currencyHeader?: string; name?: string | null; iban?: string },
): ImportSheet {
  const colOffset = opts?.colOffset ?? 2;
  const tableCol = Math.max(0, colOffset - 2);
  const header = [
    "FECHA OPERACIÓN",
    "FECHA VALOR",
    "CONCEPTO",
    opts?.currencyHeader ?? "IMPORTE EUR",
    "SALDO",
  ];
  const out: CellValue[][] = [
    line(colOffset, ["CUENTA COLECTIVOS", "FECHA"]),
    line(colOffset, [opts?.iban ?? FIXTURE_IBAN, "10/11/2026 | 14:13:53"]),
    line(colOffset, ["Titular", "Saldo"]),
    line(colOffset, ["TITULAR DE PRUEBA", "999,99 EUR"]),
    [],
    line(tableCol, header),
  ];
  for (const r of rows) {
    out.push(line(tableCol, [r.op, r.valor ?? r.op, r.concepto, r.importe, r.saldo]));
  }
  return { name: opts?.name === undefined ? "Movimientos" : opts.name, rows: out };
}
