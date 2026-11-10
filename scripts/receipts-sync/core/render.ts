// Tabla y resumen de la corrida de receipts-sync. Puro: devuelve strings (sin descripciones de productos).
import { formatIsoDmy } from "../../../src/lib/import.ts";
import { formatMoney } from "../../../src/lib/money.ts";
import type { PlanCounts, PlanRow } from "./plan.ts";

const DETAIL_MAX = 80;
const HEADERS = ["Fecha", "Tienda", "Total", "Líneas", "Acción"];

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function actionText(r: PlanRow): string {
  return r.action === "review" ? `review: ${truncate(r.detail, DETAIL_MAX)}` : r.action;
}

export function renderTable(rows: PlanRow[]): string {
  if (rows.length === 0) return "No se encontraron tickets en el rango.";
  const cells = rows.map((r) => [
    formatIsoDmy(r.date),
    r.storeCode ?? "—",
    r.totalMinor !== null && r.currency !== null ? formatMoney(r.totalMinor, r.currency) : "—",
    r.lines !== null ? String(r.lines) : "—",
    actionText(r),
  ]);
  const widths = HEADERS.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (c: string[]) =>
    c
      .map((v, i) => (i === c.length - 1 ? v : v.padEnd(widths[i])))
      .join("  ")
      .trimEnd();
  return [line(HEADERS), line(widths.map((w) => "-".repeat(w))), ...cells.map(line)].join("\n");
}

export function renderSummary(p: {
  counts: PlanCounts;
  messages: number;
  skipped: number;
  since: string;
  until: string;
}): string {
  const c = p.counts;
  return [
    `Rango: ${formatIsoDmy(p.since)} a ${formatIsoDmy(p.until)} · Correos: ${p.messages} · Adjuntos descartados: ${p.skipped}`,
    `Tickets: ${c.create} nuevos, ${c.existing} existentes, ${c.duplicate} duplicados, ${c.review} en revisión.`,
    "Dry-run: no se escribió nada.",
  ].join("\n");
}
