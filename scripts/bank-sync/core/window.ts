// Ventana por defecto "desde la última importación" (pura). Solo se usa si el proveedor la pide
// (`defaultWindow: "since-last-import"`) y el usuario no pasó --from.
import { formatIsoDmy } from "../../../src/lib/import.ts";
import { addDays } from "../../../src/lib/periods.ts";
import { MAX_SYNC_RANGE_DAYS } from "./args.ts";
import type { DateRange } from "./provider.ts";

export const SINCE_LAST_IMPORT_OVERLAP_DAYS = 3;

export function sinceLastImportRange(input: {
  /** El de args (to ya validado; from = default o explícito). */
  range: DateRange;
  fromExplicit: boolean;
  /** YYYY-MM-DD o null. */
  lastImported: string | null;
}): { range: DateRange; reason: string } {
  const { range } = input;
  if (input.fromExplicit) return { range, reason: "--from explícito" };
  if (input.lastImported === null) {
    return { range, reason: "sin movimientos importados en la cuenta enlazada: últimos 30 días" };
  }
  const last = formatIsoDmy(input.lastImported);
  let from = addDays(input.lastImported, -SINCE_LAST_IMPORT_OVERLAP_DAYS);
  const minFrom = addDays(range.to, -(MAX_SYNC_RANGE_DAYS - 1));
  let reason = `último movimiento importado el ${last} menos ${SINCE_LAST_IMPORT_OVERLAP_DAYS} días`;
  if (from < minFrom) {
    from = minFrom;
    reason = `último movimiento importado el ${last}; tope de ${MAX_SYNC_RANGE_DAYS} días`;
  } else if (from > range.to) {
    from = range.to;
    reason = `último movimiento importado el ${last}, posterior a --to`;
  }
  return { range: { from, to: range.to }, reason };
}
