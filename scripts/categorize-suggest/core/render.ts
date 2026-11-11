// Render de texto de las propuestas. Puro.
import { formatIsoDmy } from "../../../src/lib/import.ts";

export type SuggestRowView = {
  occurredAt: string;
  note: string;
  categoryName: string | null;
  confidence: string;
  reason: string;
  ownTransfer: boolean;
};

const CONFIDENCE: Record<string, string> = { high: "Alta", medium: "Media", low: "Baja" };

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function renderSuggestionTable(rows: SuggestRowView[], mask: (s: string) => string): string {
  if (rows.length === 0) return "";
  const cells = [
    ["Fecha", "Glosa", "Propuesta", "Confianza", "Motivo"],
    ...rows.map((r) => [
      formatIsoDmy(r.occurredAt),
      truncate(mask(r.note), 40),
      r.ownTransfer ? "Traspaso propio" : (r.categoryName ?? "—"),
      CONFIDENCE[r.confidence] ?? r.confidence,
      truncate(mask(r.reason), 60),
    ]),
  ];
  const widths = cells[0].map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  const line = (row: string[]) => row.map((c, i) => c.padEnd(widths[i])).join(" | ").trimEnd();
  const sep = widths.map((w) => "-".repeat(w)).join("-+-");
  return [line(cells[0]), sep, ...cells.slice(1).map(line)].join("\n");
}

export function renderSuggestionSummary(
  r: { proposed: number; withoutProposal: number; discarded: number },
  o: { committed: boolean },
): string {
  return o.committed
    ? `Propuestas de categoría: ${r.proposed} guardadas (${r.withoutProposal} sin propuesta, ${r.discarded} descartadas). Revísalas en /movimientos/por-categorizar.`
    : `Propuestas de categoría (ensayo, no se guardó nada): ${r.proposed} propuestas, ${r.withoutProposal} sin propuesta, ${r.discarded} descartadas.`;
}
