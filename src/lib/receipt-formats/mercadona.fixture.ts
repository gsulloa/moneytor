// Ticket SINTÉTICO con la estructura del ticket digital de Mercadona. Todos los valores son
// inventados; nunca pegar muestras reales.
import { cleanText } from "./rows.ts";
import type { ReceiptRow } from "./types.ts";

export type FixtureProductRow =
  | { qty: string; desc: string; unit?: string; amount?: string } // amount ausente = cabecera de granel
  | { weight: string; perKg: string; amount: string } // sublínea de granel
  | { raw: string }; // fila libre (casos de error)

export type FixtureOptions = {
  layout?: "columns" | "text";
  products?: FixtureProductRow[];
  total?: string;
  paid?: string;
  paymentLabel?: string;
  vatRows?: [rate: string, base: string, cuota: string, total: string][];
  vatTotal?: [base: string, cuota: string, total: string];
  date?: string; // "DD/MM/YYYY HH:MM"
  omit?: ("date" | "factura" | "header" | "total" | "vat")[];
  phoneSplit?: boolean;
};

export const FIXTURE_TODAY = "2026-11-10";

export const SAMPLE_PRODUCTS: FixtureProductRow[] = [
  { qty: "1", desc: "LECHE ENTERA 1L", amount: "0,95" },
  { qty: "1", desc: "PAN DE MOLDE 500 GR", amount: "1,45" },
  { qty: "1", desc: "PATATAS 2 KG.", amount: "2,99" },
];

export const SAMPLE_VAT_ROWS: [string, string, string, string][] = [
  ["4", "2,36", "0,09", "2,45"],
  ["10", "2,67", "0,27", "2,94"],
];

export const FIXTURE_SECRETS: string[] = [
  "A-00000000",
  "0000-000-000000",
  "900000000",
  "111111",
  "222222",
  "A0000000000000",
  "**** **** **** 0000",
  "CALLE FALSA, 1",
  "46000 VALÈNCIA",
  "MASTERCARD",
];

type Row = { cells: { x: number; text: string }[] };

function single(text: string, x = 10): Row {
  return { cells: [{ x, text }] };
}

export function mercadonaRows(opts: FixtureOptions = {}): ReceiptRow[] {
  const layout = opts.layout ?? "columns";
  const products = opts.products ?? SAMPLE_PRODUCTS;
  const total = opts.total ?? "5,39";
  const paid = opts.paid ?? total;
  const paymentLabel = opts.paymentLabel ?? "TARJETA BANCARIA";
  const vatRows = opts.vatRows ?? SAMPLE_VAT_ROWS;
  const vatTotal = opts.vatTotal ?? ["5,03", "0,36", "5,39"];
  const date = opts.date ?? "02/01/2026 18:30";
  const omit = opts.omit ?? [];
  const cols = layout === "columns";

  const out: Row[] = [];
  out.push(single("MERCADONA, S.A. A-00000000"));
  out.push(single("CALLE FALSA, 1"));
  out.push(single("46000 VALÈNCIA"));
  if (opts.phoneSplit) {
    out.push(single("TELÉFONO:"));
    out.push(single("900000000"));
  } else {
    out.push(single("TELÉFONO: 900000000"));
  }
  if (!omit.includes("date")) out.push(single(`${date} OP: 111111`));
  if (!omit.includes("factura")) out.push(single("FACTURA SIMPLIFICADA: 0000-000-000000"));

  if (!omit.includes("header")) {
    out.push(
      cols
        ? {
            cells: [
              { x: 10, text: "Cnt." },
              { x: 40, text: "Descripción" },
              { x: 200, text: "P. Unit" },
              { x: 260, text: "Importe" },
            ],
          }
        : single("Cnt. Descripción P. Unit Importe"),
    );
  }

  for (const p of products) {
    if ("raw" in p) {
      out.push(single(p.raw, cols ? 40 : 10));
    } else if ("weight" in p) {
      out.push(single(`${p.weight} kg ${p.perKg} €/kg ${p.amount}`, cols ? 40 : 10));
    } else if (cols) {
      const cells = [
        { x: 10, text: p.qty },
        { x: 40, text: p.desc },
      ];
      if (p.unit !== undefined) cells.push({ x: 205, text: p.unit });
      if (p.amount !== undefined) cells.push({ x: 265, text: p.amount });
      out.push({ cells });
    } else {
      const parts = [p.qty, p.desc];
      if (p.unit !== undefined) parts.push(p.unit);
      if (p.amount !== undefined) parts.push(p.amount);
      out.push(single(parts.join(" ")));
    }
  }

  if (!omit.includes("total")) {
    out.push(single(`TOTAL (€) ${total}`));
    out.push(single(`${paymentLabel} ${paid}`));
  }
  if (!omit.includes("vat")) {
    out.push(single("IVA BASE IMP. (€) CUOTA (€) TOTAL (€)"));
    for (const [rate, base, cuota, tot] of vatRows) {
      out.push(single(`${rate}% ${base} ${cuota} ${tot}`));
    }
    out.push(single(`TOTAL ${vatTotal[0]} ${vatTotal[1]} ${vatTotal[2]}`));
  }
  out.push(single("TARJ. BANCARIA: **** **** **** 0000"));
  out.push(single("AUT: 222222 ARC: 00 AID: A0000000000000"));
  out.push(single(`Importe: ${total} € MASTERCARD`));
  out.push(single("SE ADMITEN DEVOLUCIONES CON TICKET"));

  return out.map((r, i) => ({
    y: 800 - 12 * i,
    cells: r.cells,
    text: cleanText(r.cells.map((c) => c.text).join(" ")),
  }));
}
