// Tabla y resumen de la corrida de receipts-sync. Puro: devuelve strings (sin descripciones de productos).
import { formatIsoDmy } from "../../../src/lib/import.ts";
import { displayExponent, formatMinorForInput, formatMoney } from "../../../src/lib/money.ts";
import { formatFxRate } from "../../../src/lib/receipt-formats/index.ts";
import type { LinkCounts, ReceiptLinkDecision } from "../../../src/lib/receipt-formats/index.ts";
import type { ReceiptCommitResult } from "./commit.ts";
import type { PlanCounts, PlanRow } from "./plan.ts";
import type { UnlinkedReceipt } from "./repo.ts";

const DETAIL_MAX = 80;
const HEADERS = ["Fecha", "Tienda", "Total", "Líneas", "Acción", "Enlace"];
const RELINK_HEADERS = ["Fecha", "Tienda", "Total", "Enlace"];
const NONE = "—";

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function actionText(r: PlanRow): string {
  return r.action === "review" ? `review: ${truncate(r.detail, DETAIL_MAX)}` : r.action;
}

/** `12,34 €` (número es-CL + símbolo corto como sufijo). Solo para la CLI; la app usa formatMoney. */
export function formatReceiptMoney(minor: number, currency: string): string {
  try {
    const exp = displayExponent(currency);
    const value = formatMinorForInput(minor, currency).replace(",", ".");
    const parts = new Intl.NumberFormat("es-CL", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).formatToParts(value as unknown as number);
    const numTypes = new Set(["minusSign", "integer", "group", "decimal", "fraction"]);
    const num = parts
      .filter((p) => numTypes.has(p.type))
      .map((p) => p.value)
      .join("");
    const sym = parts.find((p) => p.type === "currency")?.value ?? currency;
    return `${num} ${sym}`;
  } catch {
    return formatMoney(minor, currency);
  }
}

export function linkText(
  d: ReceiptLinkDecision | undefined,
  receiptCurrency: string | null = null,
): string {
  if (!d) return NONE;
  switch (d.kind) {
    case "link": {
      const base = `link → ${d.tx.accountName} ${formatIsoDmy(d.tx.occurredAt)}`;
      return d.fxRateMicro !== null && receiptCurrency !== null
        ? `${base} · ${formatFxRate(d.fxRateMicro, receiptCurrency, d.tx.currency)}`
        : base;
    }
    case "pending":
      return "pendiente";
    case "review":
      return d.shared ? "review: candidato compartido" : `review: ${d.candidates} candidatos`;
    case "cash":
      return "efectivo";
  }
}

function layout(headers: string[], cells: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (c: string[]) =>
    c
      .map((v, i) => (i === c.length - 1 ? v : v.padEnd(widths[i])))
      .join("  ")
      .trimEnd();
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...cells.map(line)].join("\n");
}

export function renderTable(
  rows: PlanRow[],
  links: ReadonlyMap<string, ReceiptLinkDecision>,
): string {
  if (rows.length === 0) return "No se encontraron tickets en el rango.";
  const cells = rows.map((r) => [
    formatIsoDmy(r.date),
    r.storeCode ?? NONE,
    r.totalMinor !== null && r.currency !== null ? formatReceiptMoney(r.totalMinor, r.currency) : NONE,
    r.lines !== null ? String(r.lines) : NONE,
    actionText(r),
    r.externalId !== null && (r.action === "create" || r.action === "skip:existing")
      ? linkText(links.get(r.externalId), r.currency)
      : NONE,
  ]);
  return layout(HEADERS, cells);
}

/** Motivo completo de cada ticket en review (la tabla lo trunca a 80). null si no hay. */
export function renderReviewDetails(rows: PlanRow[]): string | null {
  const review = rows.filter((r) => r.action === "review");
  if (review.length === 0) return null;
  return [
    "Detalle de tickets en revisión:",
    ...review.map((r) => `- ${formatIsoDmy(r.date)}: ${r.detail}`),
  ].join("\n");
}

export function renderRelinkTable(
  items: UnlinkedReceipt[],
  links: ReadonlyMap<string, ReceiptLinkDecision>,
): string | null {
  if (items.length === 0) return null;
  const cells = items.map((r) => [
    formatIsoDmy(r.purchasedOn),
    r.storeCode,
    formatReceiptMoney(r.totalMinor, r.currency),
    linkText(links.get(r.externalId), r.currency),
  ]);
  return `Tickets anteriores sin enlace:\n${layout(RELINK_HEADERS, cells)}`;
}

export function renderSummary(p: {
  counts: PlanCounts;
  messages: number;
  skipped: number;
  since: string;
  until: string;
  links: LinkCounts;
  committed: ReceiptCommitResult | null;
}): string {
  const c = p.counts;
  const l = p.links;
  const last =
    p.committed === null
      ? "Dry-run: no se escribió nada."
      : p.committed.created + p.committed.linked === 0
        ? "Sin cambios: no había nada que escribir."
        : `Guardado: ${p.committed.created} tickets creados y ${p.committed.linked} enlazados.`;
  return [
    `Rango: ${formatIsoDmy(p.since)} a ${formatIsoDmy(p.until)} · Correos: ${p.messages} · Adjuntos descartados: ${p.skipped}`,
    `Tickets: ${c.create} nuevos, ${c.existing} existentes, ${c.duplicate} duplicados, ${c.review} en revisión.`,
    `Enlaces: ${l.link} enlazados, ${l.pending} pendientes, ${l.review} en revisión, ${l.cash} en efectivo.`,
    last,
  ].join("\n");
}
