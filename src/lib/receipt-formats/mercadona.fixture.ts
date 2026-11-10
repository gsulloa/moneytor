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
  lang?: "es" | "ca";
  products?: FixtureProductRow[];
  total?: string;
  paid?: string;
  paymentLabel?: string;
  vatRows?: [rate: string, base: string, cuota: string, total: string][];
  vatTotal?: [base: string, cuota: string, total: string];
  date?: string; // "DD/MM/YYYY HH:MM"
  omit?: ("date" | "factura" | "header" | "total" | "vat")[];
  phoneSplit?: boolean;
  cnt?: boolean; // false = cabecera sin "Cnt." (variante #85). Default true.
  descHeaderX?: number; // x de "Descripción" cuando cnt = false. Default 40.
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

const LABELS = {
  es: {
    phone: "TELÉFONO:",
    desc: "Descripción",
    importe: "Importe",
    payment: "TARJETA BANCARIA",
    vatHeader: "IVA BASE IMP. (€) CUOTA (€) TOTAL (€)",
    cardLine: "TARJ. BANCARIA: **** **** **** 0000",
    importLine: "Importe:",
    footer: "SE ADMITEN DEVOLUCIONES CON TICKET",
  },
  ca: {
    phone: "TELÈFON:",
    desc: "Descripció",
    importe: "Import",
    payment: "TARGETA BANCÀRIA",
    vatHeader: "IVA BASE IMP. (€) QUOTA (€) TOTAL (€)",
    cardLine: "TARG BANCÀRIA: **** **** **** 0000",
    importLine: "Import:",
    footer: "S'ADMETEN DEVOLUCIONS AMB TIQUET",
  },
} as const;

type Row = { cells: { x: number; text: string }[] };

function single(text: string, x = 10): Row {
  return { cells: [{ x, text }] };
}

export function mercadonaRows(opts: FixtureOptions = {}): ReceiptRow[] {
  const layout = opts.layout ?? "columns";
  const L = LABELS[opts.lang ?? "es"];
  const products = opts.products ?? SAMPLE_PRODUCTS;
  const total = opts.total ?? "5,39";
  const paid = opts.paid ?? total;
  const paymentLabel = opts.paymentLabel ?? L.payment;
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
    out.push(single(L.phone));
    out.push(single("900000000"));
  } else {
    out.push(single(`${L.phone} 900000000`));
  }
  if (!omit.includes("date")) out.push(single(`${date} OP: 111111`));
  if (!omit.includes("factura")) out.push(single("FACTURA SIMPLIFICADA: 0000-000-000000"));

  if (!omit.includes("header") && opts.cnt === false) {
    out.push(
      cols
        ? {
            cells: [
              { x: opts.descHeaderX ?? 40, text: L.desc },
              { x: 200, text: "P. Unit" },
              { x: 260, text: L.importe },
            ],
          }
        : single(`${L.desc} P. Unit ${L.importe}`),
    );
  } else if (!omit.includes("header")) {
    out.push(
      cols
        ? {
            cells: [
              { x: 10, text: "Cnt." },
              { x: 40, text: L.desc },
              { x: 200, text: "P. Unit" },
              { x: 260, text: L.importe },
            ],
          }
        : single(`Cnt. ${L.desc} P. Unit ${L.importe}`),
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
    out.push(single(L.vatHeader));
    for (const [rate, base, cuota, tot] of vatRows) {
      out.push(single(`${rate}% ${base} ${cuota} ${tot}`));
    }
    out.push(single(`TOTAL ${vatTotal[0]} ${vatTotal[1]} ${vatTotal[2]}`));
  }
  out.push(single(L.cardLine));
  out.push(single("AUT: 222222 ARC: 00 AID: A0000000000000"));
  out.push(single(`${L.importLine} ${total} € MASTERCARD`));
  out.push(single(L.footer));

  return out.map((r, i) => ({
    y: 800 - 12 * i,
    cells: r.cells,
    text: cleanText(r.cells.map((c) => c.text).join(" ")),
  }));
}

// Variante #87: sin "Cnt." y con la tabla de IVA sin columna TOTAL. Celdas separadas, con las x de la issue
// en el bloque final; las x de cabecera y productos son inventadas.
export type NoVatTotalFixtureOptions = {
  products?: FixtureProductRow[];
  total?: string;
  paid?: string;
  vatRows?: [rate: string, base: string, cuota: string][];
  vatTotal?: [base: string, cuota: string];
  vatHeaderTotalCol?: boolean; // true = agrega "TOTAL (€)" a la cabecera de IVA (caso de error)
  cardLabel?: "TARJ BANCARIA:" | "TARJ. BANCARIA:";
  aidSplit?: boolean; // default true (AID en la fila siguiente)
};

export type NoVatTotalPreset = {
  products: FixtureProductRow[];
  total: string;
  vatRows: [string, string, string][];
  vatTotal: [string, string];
};

export const NO_VAT_TOTAL_ONE_RATE: NoVatTotalPreset = {
  products: [
    { qty: "1", desc: "FILETE PECHUGA", amount: "4,50" },
    { qty: "2", desc: "COLA ZERO FRIO", unit: "1,20", amount: "2,40" },
  ],
  total: "6,90",
  vatRows: [["10", "6,27", "0,63"]],
  vatTotal: ["6,27", "0,63"],
};

export const NO_VAT_TOTAL_THREE_RATES: NoVatTotalPreset = {
  products: [
    { qty: "6", desc: "LECHE DESNATADA P", unit: "0,85", amount: "5,10" },
    { qty: "1", desc: "24 HUEVOS CLASE M", amount: "2,10" },
    { qty: "1", desc: "PLATANO" },
    { weight: "0,532", perKg: "2,99", amount: "1,59" },
    { qty: "1", desc: "FILETE PECHUGA", amount: "4,50" },
    { qty: "2", desc: "COLA ZERO FRIO", unit: "1,20", amount: "2,40" },
  ],
  total: "15,69",
  vatRows: [
    ["4", "8,45", "0,34"],
    ["10", "4,09", "0,41"],
    ["21", "1,98", "0,42"],
  ],
  vatTotal: ["14,52", "1,17"],
};

export function mercadonaNoVatTotalRows(opts: NoVatTotalFixtureOptions = {}): ReceiptRow[] {
  const base = NO_VAT_TOTAL_ONE_RATE;
  const products = opts.products ?? base.products;
  const total = opts.total ?? base.total;
  const paid = opts.paid ?? total;
  const vatRows = opts.vatRows ?? base.vatRows;
  const vatTotal = opts.vatTotal ?? base.vatTotal;
  const cardLabel = opts.cardLabel ?? "TARJ BANCARIA:";
  const aidSplit = opts.aidSplit ?? true;
  const rateX = (rate: string) => (rate.length === 1 ? 104 : 99);
  const baseX = (s: string) => (s.length >= 5 ? 283 : 288);
  const c = (x: number, text: string) => ({ x, text });

  const out: Row[] = [];
  out.push({ cells: [c(150, "MERCADONA, S.A."), c(330, "A-00000000")] });
  out.push({ cells: [c(230, "CALLE FALSA, 1")] });
  out.push({ cells: [c(230, "46000 VALÈNCIA")] });
  out.push({ cells: [c(210, "TELÉFONO: 900000000")] });
  out.push({ cells: [c(41, "02/01/2026 18:30"), c(434, "OP: 111111")] });
  out.push({ cells: [c(41, "FACTURA SIMPLIFICADA: 0000-000-000000")] });
  out.push({ cells: [c(41, "Descripción"), c(430, "P. Unit"), c(497, "Importe")] });
  for (const p of products) {
    if ("raw" in p) {
      out.push({ cells: [c(60, p.raw)] });
    } else if ("weight" in p) {
      out.push({ cells: [c(60, `${p.weight} kg`), c(300, `${p.perKg} €/kg`), c(529, p.amount)] });
    } else {
      const cells = [c(41, p.qty), c(60, p.desc)];
      if (p.unit !== undefined) cells.push(c(440, p.unit));
      if (p.amount !== undefined) cells.push(c(529, p.amount));
      out.push({ cells });
    }
  }
  out.push({ cells: [c(391, "TOTAL (€)"), c(529, total)] });
  out.push({ cells: [c(281, "TARJETA BANCARIA"), c(529, paid)] });
  const vatHeader = [c(100, "IVA"), c(207, "BASE IMPONIBLE (€)"), c(444, "CUOTA (€)")];
  if (opts.vatHeaderTotalCol) vatHeader.push(c(520, "TOTAL (€)"));
  out.push({ cells: vatHeader });
  for (const [rate, b, cuota] of vatRows) {
    out.push({ cells: [c(rateX(rate), `${rate}%`), c(baseX(b), b), c(476, cuota)] });
  }
  out.push({ cells: [c(82, "TOTAL"), c(baseX(vatTotal[0]), vatTotal[0]), c(476, vatTotal[1])] });
  out.push({ cells: [c(41, `${cardLabel} **** **** **** 0000`)] });
  if (aidSplit) {
    out.push({ cells: [c(41, "AUT: 222222 ARC: 00 AID:")] });
    out.push({ cells: [c(41, "A0000000000000")] });
  } else {
    out.push({ cells: [c(41, "AUT: 222222 ARC: 00 AID: A0000000000000")] });
  }
  out.push({ cells: [c(41, `Importe: ${total} €`), c(434, "MASTERCARD")] });
  out.push({ cells: [c(120, "SE ADMITEN DEVOLUCIONES CON TICKET")] });

  return out.map((r, i) => ({
    y: 800 - 12 * i,
    cells: r.cells,
    text: cleanText(r.cells.map((cell) => cell.text).join(" ")),
  }));
}
