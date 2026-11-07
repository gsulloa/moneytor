// Definición pura de la plantilla de importación (hojas xlsx + CSV). La hoja "Instrucciones" y la
// validación comparten esta fuente (IMPORT_COLUMN_DOCS / IMPORT_HEADERS). Sin imports de librerías
// de Excel: los tipos son estructurales y compatibles con `write-excel-file`.
import {
  IMPORT_FIELDS_ORDER,
  IMPORT_HEADERS,
  IMPORT_MAX_ROWS,
  NOTE_HEADER_ALIASES,
} from "./import.ts";

export const TEMPLATE_FILE_BASENAME = "plantilla-movimientos";

export const IMPORT_COLUMN_DOCS: { column: string; required: string; rules: string; example: string }[] = [
  {
    column: "Fecha",
    required: "Sí",
    rules: "dd-mm-aaaa, dd/mm/aaaa, aaaa-mm-dd o una fecha de Excel. No puede ser posterior a mañana.",
    example: "05-11-2026",
  },
  {
    column: "Tipo",
    required: "Sí",
    rules: "Ingreso, Gasto o Transferencia (también I, G, T). Sin distinguir mayúsculas ni tildes.",
    example: "Gasto",
  },
  {
    column: "Cuenta",
    required: "Sí",
    rules: "Nombre de una cuenta activa que ya exista. En transferencias es la cuenta de origen.",
    example: "Banco Estado",
  },
  {
    column: "Cuenta destino",
    required: "Solo transferencias",
    rules: "Cuenta de destino, distinta de la de origen. Debe ir vacía en ingresos y gastos.",
    example: "Cuenta Euros",
  },
  {
    column: "Categoría",
    required: "Ingresos y gastos",
    rules: "Categoría del mismo tipo (de ingreso o de gasto). Debe ir vacía en transferencias.",
    example: "Comida",
  },
  {
    column: "Monto",
    required: "Sí",
    rules: "Mayor a 0, en la moneda de la cuenta. Formatos 12.990, 1.234,56 o 1234.56. En transferencias es el monto que sale.",
    example: "12.990",
  },
  {
    column: "Monto destino",
    required: "Transferencias entre monedas distintas",
    rules: "Monto que entra en la cuenta destino, en su moneda. Se ignora si ambas cuentas tienen la misma moneda.",
    example: "13,50",
  },
  {
    column: "Moneda",
    required: "No",
    rules: "Código de la moneda de la cuenta (CLP, USD, EUR…). Si viene, debe coincidir con la cuenta.",
    example: "CLP",
  },
  {
    column: "Nota",
    required: "No",
    rules: `Texto libre, hasta 500 caracteres. También se acepta el encabezado ${NOTE_HEADER_ALIASES.join(", ")} (sin distinguir mayúsculas ni tildes).`,
    example: "Supermercado",
  },
];

export const TEMPLATE_NOTES = [
  `Máximo ${IMPORT_MAX_ROWS.toLocaleString("es-CL")} filas con datos y 2 MB por archivo.`,
  "La primera fila de la hoja «Movimientos» debe tener los encabezados; el orden de las columnas da igual.",
  "Las cuentas deben existir antes de importar (créalas en Cuentas).",
];

type ExampleRow = {
  date: [number, number, number]; // año, mes (1-12), día
  type: string;
  account: string;
  toAccount: string | null;
  category: string | null;
  amount: number;
  amountIn: number | null;
  currency: string;
  note: string;
};

export const TEMPLATE_EXAMPLE_ROWS: ExampleRow[] = [
  {
    date: [2026, 11, 5],
    type: "Gasto",
    account: "Banco Estado",
    toAccount: null,
    category: "Comida",
    amount: 12990,
    amountIn: null,
    currency: "CLP",
    note: "Supermercado",
  },
  {
    date: [2026, 11, 1],
    type: "Ingreso",
    account: "Banco Estado",
    toAccount: null,
    category: "Sueldo",
    amount: 1500000,
    amountIn: null,
    currency: "CLP",
    note: "Sueldo noviembre",
  },
  {
    date: [2026, 11, 3],
    type: "Transferencia",
    account: "Banco Estado",
    toAccount: "Cuenta Euros",
    category: null,
    amount: 15000,
    amountIn: 13.5,
    currency: "CLP",
    note: "Cambio a euros",
  },
];

export type TemplateCell =
  | string
  | number
  | null
  | { value: string | number | Date; type?: DateConstructor; format?: string; fontWeight?: "bold" };
export type TemplateSheet = {
  sheet: string;
  data: TemplateCell[][];
  columns: { width: number }[];
};

export function buildTemplateSheets(): TemplateSheet[] {
  const headerRow: TemplateCell[] = IMPORT_FIELDS_ORDER.map((f) => ({
    value: IMPORT_HEADERS[f],
    fontWeight: "bold",
  }));
  const rows: TemplateCell[][] = TEMPLATE_EXAMPLE_ROWS.map((r) => [
    { value: new Date(Date.UTC(r.date[0], r.date[1] - 1, r.date[2])), type: Date, format: "dd-mm-yyyy" },
    r.type,
    r.account,
    r.toAccount,
    r.category,
    r.amount,
    r.amountIn === null ? null : { value: r.amountIn, format: "0.00" },
    r.currency,
    r.note,
  ]);
  const docsHeader: TemplateCell[] = ["Columna", "Obligatoria", "Formato / reglas", "Ejemplo"].map((value) => ({
    value,
    fontWeight: "bold",
  }));
  const docs: TemplateCell[][] = [
    docsHeader,
    ...IMPORT_COLUMN_DOCS.map((d) => [d.column, d.required, d.rules, d.example]),
    [],
    ...TEMPLATE_NOTES.map((n) => [n]),
  ];
  return [
    {
      sheet: "Movimientos",
      data: [headerRow, ...rows],
      columns: [16, 16, 20, 20, 18, 14, 16, 10, 28].map((width) => ({ width })),
    },
    {
      sheet: "Instrucciones",
      data: docs,
      columns: [18, 30, 70, 16].map((width) => ({ width })),
    },
  ];
}

function csvField(s: string): string {
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const clNumber = new Intl.NumberFormat("es-CL");
const clDecimal2 = new Intl.NumberFormat("es-CL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** CSV UTF-8 con BOM y separador `;` para que Excel es-CL lo abra bien. */
export function buildTemplateCsv(): string {
  const lines: string[] = [IMPORT_FIELDS_ORDER.map((f) => csvField(IMPORT_HEADERS[f])).join(";")];
  for (const r of TEMPLATE_EXAMPLE_ROWS) {
    const [y, m, d] = r.date;
    const date = `${String(d).padStart(2, "0")}-${String(m).padStart(2, "0")}-${y}`;
    lines.push(
      [
        date,
        r.type,
        r.account,
        r.toAccount ?? "",
        r.category ?? "",
        clNumber.format(r.amount),
        r.amountIn === null ? "" : clDecimal2.format(r.amountIn),
        r.currency,
        r.note,
      ]
        .map(csvField)
        .join(";"),
    );
  }
  return "﻿" + lines.join("\r\n");
}
