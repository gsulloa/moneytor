// Parser del ticket digital de Mercadona (filas de texto del PDF). Puro y síncrono.
// Acepta la plantilla en castellano y en catalán/valenciano, con o sin columna `Cnt.` y con o sin columna `TOTAL`
// en la tabla de IVA (docs/receipts.md §2).
// Omite el estacionamiento gratuito (PARKING/APARCAMENT a 0,00 y su fila ENTRADA … SALIDA|SORTIDA …).
// Lee NIF, dirección, teléfono, OP, tarjeta, AUT, AID y marca solo para ubicarse: nunca los devuelve.
import { parseMoneyInput } from "../money.ts";
import { normalizeDescription } from "../sync-engine/text.ts";
import { isValidIsoDate } from "../transactions.ts";
import { productKey } from "./product-key.ts";
import { cleanText } from "./rows.ts";
import type {
  ParsedReceiptItem,
  ReceiptFormat,
  ReceiptParseResult,
  ReceiptPaymentMethod,
  ReceiptRow,
} from "./types.ts";

const MAX_ERRORS = 5;
const QTY_X_TOLERANCE = 2; // px; misma tolerancia que las filas
const AMT = String.raw`\d{1,3}(?:\.\d{3})*,\d{2}`; // importe es-ES
const EUR = String.raw`\s?€?`; // € pegado, separado o ausente
const AMOUNT_RE = new RegExp(`^(${AMT})${EUR}$`);
const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})\s+OP:\s*(\d+)$/;
const FACTURA_RE = /^FACTURA SIMPLIFICADA:\s*(\d{4})-(\d{3})-(\d+)$/;
// Cnt. es opcional: hay una variante sin esa columna (#85).
const PRODUCTS_HEADER_RE = /^(?:Cnt\.\s+)?Descripci(?:ón|ó)(?:\s|$)/u;
const TOTAL_START_RE = /^TOTAL \(€\)/;
const TOTAL_RE = new RegExp(`^TOTAL \\(€\\)\\s+(${AMT})${EUR}$`);
const PAYMENT_RE = new RegExp(`^(\\p{Lu}[\\p{Lu}.· ]*?)\\s+(${AMT})${EUR}$`, "u");
const CARD_LABELS = new Set(["TARJETA BANCARIA", "TARGETA BANCARIA"]);
const CASH_LABELS = new Set(["EFECTIVO", "EFECTIU"]);
const VAT_HEADER_RE = /^IVA\s+BASE IMP/;
const VAT_ROW_RE = new RegExp(
  `^(\\d{1,2})%\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}$`,
);
const VAT_TOTAL_RE = new RegExp(`^TOTAL\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}$`);
// Variante sin columna TOTAL en la tabla de IVA (#87): `IVA BASE IMPONIBLE (€) CUOTA (€)`.
const VAT_HEADER_TOTAL_COL_RE = /\sTOTAL(?:\s|$)/;
const VAT_ROW_NO_TOTAL_RE = new RegExp(`^(\\d{1,2})%\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}$`);
const VAT_TOTAL_NO_TOTAL_RE = new RegExp(`^TOTAL\\s+(${AMT})${EUR}\\s+(${AMT})${EUR}$`);
const PRODUCT_TEXT_RE = new RegExp(`^(\\d+)\\s+(.+?)(?:\\s+(${AMT}))?\\s+(${AMT})${EUR}$`);
const PRODUCT_NO_AMOUNT_RE = /^(\d+)\s+(.+)$/; // solo cabecera de granel
const WEIGHT_RE = new RegExp(
  `^(\\d+),(\\d{3})\\s*kg\\s+(${AMT})\\s*€\\/kg\\s+(${AMT})${EUR}$`,
  "i",
);
// Importe negativo como token propio ("-0,30", "- 0,30"); no un guion dentro de una palabra ("2-0,50").
const NEGATIVE_AMOUNT_RE = new RegExp(`(?:^|\\s)-\\s?${AMT}(?:${EUR})?(?=\\s|$)`);
const ATTACHMENT_NAME_RE = /^\d{8} Mercadona \d{1,4}(?:\.\d{3})*,\d{2} ?€\.pdf$/i;
const BANK_NOTE_RE = /MERCADONA/;
// Estacionamiento gratuito (#125): «1 PARKING 0,00» seguido de «ENTRADA 15:33 SALIDA 15:44»
// (catalán: SORTIDA). Ninguna de las dos filas se guarda: receipt_items exige total_minor > 0.
const PARKING_KEYS = new Set(["PARKING", "APARCAMENT"]);
const PARKING_TIMES_RE = /^ENTRADA\s+(\d{1,2}):(\d{2})\s+(?:SALIDA|SORTIDA)\s+(\d{1,2}):(\d{2})$/;

function amountMinor(s: string): number | null {
  const t = s.replace(/\s?€$/, "");
  if (!new RegExp(`^${AMT}$`).test(t)) return null;
  const r = parseMoneyInput(t, "EUR");
  return r.ok ? r.minor : null;
}

function weightGrams(int: string, dec3: string): number {
  return Number(int) * 1000 + Number(dec3);
}

function isClock(hh: string, mm: string): boolean {
  return Number(hh) <= 23 && Number(mm) <= 59;
}

function rowSnippet(text: string): string {
  return text.slice(0, 60);
}

function fail(errors: string[]): ReceiptParseResult {
  const shown = errors.slice(0, MAX_ERRORS);
  if (errors.length > MAX_ERRORS) shown.push(`…y ${errors.length - MAX_ERRORS} errores más.`);
  return { ok: false, errors: shown };
}

type DraftItem = {
  rowIndex: number;
  description: string;
  key: string;
  quantity: number;
  unitPriceMinor: number | null;
  totalMinor: number | null;
  weightG: number | null;
};

function minQtyCellX(rows: { x: number; text: string }[][]): number | undefined {
  let min: number | undefined;
  for (const cells of rows) {
    if (cells.length >= 2 && /^\d+$/.test(cells[0].text)) {
      if (min === undefined || cells[0].x < min) min = cells[0].x;
    }
  }
  return min;
}

function parseProducts(
  productRows: ReceiptRow[],
  header: ReceiptRow,
): { items: ParsedReceiptItem[]; errors: string[] } {
  const errors: string[] = [];
  const drafts: DraftItem[] = [];
  let parkingRow = -1; // índice de la última fila de estacionamiento omitida
  const texts = productRows.map((r) => cleanText(r.text));

  const headerCells = header.cells.map((c) => ({ x: c.x, text: cleanText(c.text) }));
  const cntX = headerCells.find((c) => c.text.startsWith("Cnt"))?.x;
  const descX = headerCells.find((c) => c.text.startsWith("Descrip"))?.x;
  const unitX = headerCells.find((c) => c.text.includes("Unit"))?.x;
  const importeX = headerCells.find((c) => c.text.startsWith("Import"))?.x;
  const rowCells = productRows.map((r) => r.cells.map((c) => ({ x: c.x, text: cleanText(c.text) })));
  const hasCnt = cntX !== undefined && descX !== undefined && cntX < descX;
  // Sin Cnt.: la x de la cantidad sale de las filas (mínima x de una primera celda entera).
  const qtyX = hasCnt ? undefined : minQtyCellX(rowCells);
  const columns =
    descX !== undefined && importeX !== undefined && (hasCnt || qtyX !== undefined);
  const descXv = descX ?? 0;
  const numMinX = columns ? (descXv + (unitX ?? importeX ?? 0)) / 2 : 0;
  const isQtyCell = (c: { x: number; text: string }): boolean =>
    /^\d+$/.test(c.text) &&
    (hasCnt ? c.x < descXv : qtyX !== undefined && c.x <= qtyX + QTY_X_TOLERANCE);

  for (let i = 0; i < productRows.length; i++) {
    const n = i + 1;
    const text = texts[i];

    if (NEGATIVE_AMOUNT_RE.test(text)) {
      errors.push(
        `Fila ${n} de productos: descuentos o devoluciones aún no soportados («${rowSnippet(text)}»).`,
      );
      continue;
    }

    const pt = PARKING_TIMES_RE.exec(text);
    if (pt && parkingRow === i - 1 && isClock(pt[1], pt[2]) && isClock(pt[3], pt[4])) {
      parkingRow = -1; // una sola fila de horas por estacionamiento
      continue;
    }

    const w = WEIGHT_RE.exec(text);
    if (w) {
      const prev = drafts[drafts.length - 1];
      if (!prev || prev.rowIndex !== i - 1 || prev.weightG !== null) {
        errors.push(`Fila ${n} de productos no reconocida («${rowSnippet(text)}»).`);
        continue;
      }
      if (prev.quantity !== 1) {
        errors.push(`Fila ${n} de productos: granel con cantidad distinta de 1.`);
        continue;
      }
      const weightG = weightGrams(w[1], w[2]);
      const perKg = amountMinor(w[3]);
      const amount = amountMinor(w[4]);
      if (perKg === null || amount === null || amount <= 0) {
        errors.push(`Fila ${n} de productos: importe de granel inválido.`);
        continue;
      }
      if (prev.totalMinor !== null && prev.totalMinor !== amount) {
        errors.push(`Fila ${n} de productos: el importe de granel no coincide con la fila anterior.`);
        continue;
      }
      if (Math.abs(Math.floor((weightG * perKg + 500) / 1000) - amount) > 1) {
        errors.push(`Fila ${n} de productos: peso × precio por kg no cuadra con el importe.`);
        continue;
      }
      prev.weightG = weightG;
      prev.unitPriceMinor = perKg;
      prev.totalMinor = amount;
      continue;
    }

    let qty: string | null = null;
    let desc: string | null = null;
    let unit: string | null = null;
    let importe: string | null = null;
    let pendingBulk = false;

    if (columns) {
      const cells = rowCells[i];
      if (cells.length > 1 && isQtyCell(cells[0])) {
        const nums: string[] = [];
        let end = cells.length;
        while (end > 1 && nums.length < 2) {
          const c = cells[end - 1];
          if (AMOUNT_RE.test(c.text) && c.x >= numMinX) {
            nums.unshift(c.text);
            end--;
          } else break;
        }
        const d = cells
          .slice(1, end)
          .map((c) => c.text)
          .filter((t) => t !== "")
          .join(" ");
        if (d !== "" && nums.length >= 1) {
          qty = cells[0].text;
          desc = d;
          importe = nums[nums.length - 1];
          unit = nums.length === 2 ? nums[0] : null;
        }
      }
    }

    if (qty === null) {
      const m = PRODUCT_TEXT_RE.exec(text);
      if (m) {
        qty = m[1];
        desc = m[2];
        unit = m[3] ?? null;
        importe = m[4];
        // Con Cnt. = 1 el ticket no trae P. Unit (§2): un número distinto del importe es parte de la descripción
        // ("1 FANTA 0,33 1,20"). Si es igual al importe se mantiene como P. Unit.
        if (unit !== null && m[1] === "1" && unit !== importe) {
          desc = `${desc} ${unit}`;
          unit = null;
        }
      }
    }

    if (qty === null) {
      const m = PRODUCT_NO_AMOUNT_RE.exec(text);
      if (m && i + 1 < texts.length && WEIGHT_RE.test(texts[i + 1])) {
        qty = m[1];
        desc = m[2];
        pendingBulk = true;
      }
    }

    if (qty === null || desc === null) {
      errors.push(`Fila ${n} de productos no reconocida («${rowSnippet(text)}»).`);
      continue;
    }

    const quantity = Number(qty);
    if (!Number.isInteger(quantity) || quantity < 1) {
      errors.push(`Fila ${n} de productos: cantidad inválida.`);
      continue;
    }
    const description = cleanText(desc);
    const key = productKey(description);
    if (key === "") {
      errors.push(`Fila ${n} de productos: descripción vacía.`);
      continue;
    }
    if (
      !pendingBulk &&
      quantity === 1 &&
      PARKING_KEYS.has(key) &&
      importe !== null &&
      amountMinor(importe) === 0 &&
      (unit === null || amountMinor(unit) === 0)
    ) {
      parkingRow = i;
      continue;
    }
    let totalMinor: number | null = null;
    if (!pendingBulk) {
      totalMinor = importe === null ? null : amountMinor(importe);
      if (totalMinor === null || totalMinor <= 0) {
        errors.push(`Fila ${n} de productos: importe inválido («${rowSnippet(text)}»).`);
        continue;
      }
    }
    const unitPriceMinor = unit ? amountMinor(unit) : null;
    if (unit && (unitPriceMinor === null || unitPriceMinor <= 0)) {
      errors.push(`Fila ${n} de productos: precio unitario inválido («${rowSnippet(text)}»).`);
      continue;
    }

    const bulkNext = i + 1 < texts.length && WEIGHT_RE.test(texts[i + 1]);
    if (!pendingBulk && !bulkNext) {
      if (unitPriceMinor !== null && quantity * unitPriceMinor !== totalMinor) {
        errors.push(`Fila ${n} de productos: cantidad × precio unitario no cuadra con el importe.`);
        continue;
      }
      if (unitPriceMinor === null && quantity > 1) {
        errors.push(`Fila ${n} de productos: varias unidades sin precio unitario.`);
        continue;
      }
    }

    drafts.push({
      rowIndex: i,
      description,
      key,
      quantity,
      unitPriceMinor,
      totalMinor,
      weightG: null,
    });
  }

  const items: ParsedReceiptItem[] = [];
  for (const d of drafts) {
    if (d.totalMinor === null) {
      errors.push(`Fila ${d.rowIndex + 1} de productos no reconocida (granel sin importe).`);
      continue;
    }
    items.push({
      lineNo: items.length + 1,
      description: d.description,
      productKey: d.key,
      quantity: d.quantity,
      weightG: d.weightG,
      unitPriceMinor: d.unitPriceMinor,
      totalMinor: d.totalMinor,
      vatRateBp: null,
    });
  }
  return { items, errors };
}

function parse(rows: ReceiptRow[], today: string): ReceiptParseResult {
  const texts = rows.map((r) => cleanText(r.text));

  const h = texts.findIndex((t) => PRODUCTS_HEADER_RE.test(t));
  if (h < 0) return fail(["Falta la cabecera de productos (Descripción / Descripció)."]);

  const before = texts.slice(0, h);
  let dateMatch: RegExpExecArray | null = null;
  let facturaMatch: RegExpExecArray | null = null;
  for (const t of before) {
    if (!dateMatch) dateMatch = DATE_RE.exec(t);
    if (!facturaMatch) facturaMatch = FACTURA_RE.exec(t);
  }
  if (!dateMatch) return fail(["Falta la fecha del ticket."]);
  if (!facturaMatch) return fail(["Falta FACTURA SIMPLIFICADA."]);

  const purchasedOn = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`;
  if (!isValidIsoDate(purchasedOn)) return fail(["Fecha del ticket inválida."]);
  if (purchasedOn > today) return fail(["La fecha del ticket es futura."]);
  const hh = Number(dateMatch[4]);
  const mm = Number(dateMatch[5]);
  if (hh > 23 || mm > 59) return fail(["Hora del ticket inválida."]);
  const purchasedTime = `${dateMatch[4]}:${dateMatch[5]}`;

  const storeCode = facturaMatch[1];
  const externalId = `${facturaMatch[1]}-${facturaMatch[2]}-${facturaMatch[3]}`;

  const t = texts.findIndex((x, idx) => idx > h && TOTAL_START_RE.test(x));
  if (t < 0) return fail(["Falta TOTAL (€)."]);
  const totalMatch = TOTAL_RE.exec(texts[t]);
  const totalMinor = totalMatch ? amountMinor(totalMatch[1]) : null;
  if (totalMinor === null) return fail(["TOTAL (€) no reconocido."]);

  const v = texts.findIndex((x, idx) => idx > t && VAT_HEADER_RE.test(x));
  if (v < 0) return fail(["Falta la tabla de IVA."]);

  const paymentRows = texts.slice(t + 1, v);
  const payMatch = paymentRows.length === 1 ? PAYMENT_RE.exec(paymentRows[0]) : null;
  const paidMinor = payMatch ? amountMinor(payMatch[2]) : null;
  if (!payMatch || paidMinor === null) return fail(["Bloque de pago no reconocido."]);
  const medio = normalizeDescription(payMatch[1]);
  const paymentMethod: ReceiptPaymentMethod =
    CARD_LABELS.has(medio) ? "card" : CASH_LABELS.has(medio) ? "cash" : "other";

  const vatHasTotalCol = VAT_HEADER_TOTAL_COL_RE.test(texts[v]);
  const vatRowRe = vatHasTotalCol ? VAT_ROW_RE : VAT_ROW_NO_TOTAL_RE;
  const vatTotalRe = vatHasTotalCol ? VAT_TOTAL_RE : VAT_TOTAL_NO_TOTAL_RE;
  const rates = new Set<number>();
  let k = v + 1;
  while (k < texts.length) {
    const m = vatRowRe.exec(texts[k]);
    if (!m) break;
    rates.add(Number(m[1]) * 100);
    k++;
  }
  const vatTotalMatch = k < texts.length ? vatTotalRe.exec(texts[k]) : null;
  if (rates.size === 0 || !vatTotalMatch) return fail(["Tabla de IVA no reconocida."]);
  let vatTotalMinor: number | null;
  if (vatHasTotalCol) {
    vatTotalMinor = amountMinor(vatTotalMatch[3]);
  } else {
    const b = amountMinor(vatTotalMatch[1]);
    const c = amountMinor(vatTotalMatch[2]);
    vatTotalMinor = b === null || c === null ? null : b + c;
  }
  const itemVat = rates.size === 1 ? [...rates][0] : null;

  const { items, errors } = parseProducts(rows.slice(h + 1, t), rows[h]);

  if (items.length === 0 && errors.length === 0) {
    errors.push("El ticket no tiene líneas de producto.");
  }
  if (errors.length === 0) {
    const sum = items.reduce((acc, it) => acc + it.totalMinor, 0);
    if (sum !== totalMinor) errors.push("La suma de las líneas no cuadra con TOTAL (€).");
    if (vatTotalMinor !== totalMinor) {
      errors.push("El total de la tabla de IVA no cuadra con TOTAL (€).");
    }
    if (paidMinor !== totalMinor) errors.push("El importe pagado no cuadra con TOTAL (€).");
  } else if (items.length === 0) {
    errors.push("El ticket no tiene líneas de producto.");
  }
  if (errors.length > 0) return fail(errors);

  return {
    ok: true,
    receipt: {
      merchant: "mercadona",
      externalId,
      storeCode,
      purchasedOn,
      purchasedTime,
      currency: "EUR",
      totalMinor,
      paymentMethod,
      items: items.map((it) => ({
        lineNo: it.lineNo,
        description: it.description,
        productKey: it.productKey,
        quantity: it.quantity,
        weightG: it.weightG,
        unitPriceMinor: it.unitPriceMinor,
        totalMinor: it.totalMinor,
        vatRateBp: itemVat,
      })),
    },
  };
}

export const mercadona: ReceiptFormat = {
  id: "mercadona",
  label: "Mercadona",
  currency: "EUR",
  attachmentNameRe: ATTACHMENT_NAME_RE,
  bankNoteRe: BANK_NOTE_RE,
  parse,
};
