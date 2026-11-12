// Exportación de movimientos a CSV (#104). Lógica pura: la usan el route handler, el diálogo
// y los tests. Los imports de runtime llevan extensión `.ts`.
import { formatMinorPlain } from "./money.ts";
import {
  MAX_RANGE_DAYS,
  customRange,
  monthsBackStart,
  periodFor,
  type PeriodRange,
} from "./periods.ts";
import {
  isValidIsoDate,
  type TransactionTypeValue,
  type TransferDirectionValue,
} from "./transactions.ts";

export const EXPORT_MAX_ROWS = 10_000;
export const EXPORT_MAX_DAYS = MAX_RANGE_DAYS;
export const EXPORT_PATH = "/movimientos/exportar";
export const EXPORT_HEADERS = [
  "Fecha",
  "Cuenta",
  "Tipo",
  "Monto",
  "Moneda",
  "Categoría",
  "Nota",
] as const;

export type ExportRow = {
  occurredAt: string;
  accountName: string;
  currency: string;
  type: TransactionTypeValue;
  transferDirection: TransferDirectionValue | null;
  amountMinor: number;
  categoryName: string | null;
  note: string | null;
};

/** Mes calendario completo anterior al de `today`. ("2026-01-15") → 2025-12-01..2025-12-31. */
export function previousMonthRange(today: string): PeriodRange {
  return periodFor(monthsBackStart(today, 2), "monthly");
}

/** Del día 1 del mes de `today` hasta `today`. ("2026-11-12") → 2026-11-01..2026-11-12. */
export function currentMonthToDateRange(today: string): PeriodRange {
  return { start: periodFor(today, "monthly").start, end: today };
}

export type ExportRangeResult = { ok: true; range: PeriodRange } | { ok: false; error: string };

/** Valida desde/hasta (strings crudos de la URL o del form). */
export function parseExportRange(
  desde: string | null | undefined,
  hasta: string | null | undefined,
): ExportRangeResult {
  if (!desde || !hasta || !isValidIsoDate(desde) || !isValidIsoDate(hasta)) {
    return { ok: false, error: "Fechas inválidas. Usa el formato AAAA-MM-DD." };
  }
  if (desde > hasta) {
    return { ok: false, error: "La fecha «Desde» debe ser anterior o igual a «Hasta»." };
  }
  const range = customRange(desde, hasta);
  if (!range) return { ok: false, error: `El rango no puede superar ${EXPORT_MAX_DAYS} días.` };
  return { ok: true, range };
}

/** Signo del movimiento: gasto y salida de transferencia negativos; ingreso y entrada positivos. */
export function signedAmountMinor(
  type: TransactionTypeValue,
  direction: TransferDirectionValue | null,
  amountMinor: number,
): number {
  if (type === "expense") return -amountMinor;
  if (type === "income") return amountMinor;
  if (direction === "out") return -amountMinor;
  if (direction === "in") return amountMinor;
  throw new Error("Transferencia sin dirección");
}

export function exportTypeLabel(
  type: TransactionTypeValue,
  direction: TransferDirectionValue | null,
): string {
  if (type === "expense") return "Gasto";
  if (type === "income") return "Ingreso";
  return direction === "out" ? "Transferencia (salida)" : "Transferencia (entrada)";
}

/** Escapa un campo CSV (separador coma). */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Texto libre: neutraliza fórmulas antes de escapar. */
export function csvTextField(value: string | null): string {
  let v = value ?? "";
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return csvField(v);
}

const BOM = "﻿";

/** CSV completo: BOM + encabezado + filas, separadas por "\r\n", sin salto final. */
export function buildTransactionsCsv(rows: ExportRow[]): string {
  const lines = [EXPORT_HEADERS.map(csvField).join(",")];
  for (const r of rows) {
    lines.push(
      [
        csvField(r.occurredAt),
        csvTextField(r.accountName),
        csvField(exportTypeLabel(r.type, r.transferDirection)),
        csvField(
          formatMinorPlain(
            signedAmountMinor(r.type, r.transferDirection, r.amountMinor),
            r.currency,
          ),
        ),
        csvField(r.currency),
        csvTextField(r.type === "transfer" ? null : r.categoryName),
        csvTextField(r.note),
      ].join(","),
    );
  }
  return BOM + lines.join("\r\n");
}

/** "moneytor-movimientos-2026-10-01_2026-10-31.csv" */
export function exportFileName(range: PeriodRange): string {
  return `moneytor-movimientos-${range.start}_${range.end}.csv`;
}

/** "/movimientos/exportar?desde=…&hasta=…" */
export function exportHref(range: PeriodRange): string {
  const params = new URLSearchParams({ desde: range.start, hasta: range.end });
  return `${EXPORT_PATH}?${params.toString()}`;
}
