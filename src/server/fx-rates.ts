import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { buildFxTable, type FxMonthRow, type FxTable } from "../lib/fx-rates";
import { pgErrorCode } from "./pg-errors";

export { fxRateCtes } from "../db/fx-rate-sql";

/** coalesce(json_agg(...) from fx_month f [where …], '[]'::json). Requiere fxRateCtes en el WITH. */
export function fxMonthJson(where?: SQL): SQL {
  return sql`coalesce((select json_agg(json_build_object('from', f.from_cur, 'to', f.to_cur, 'month', f.month,
                                                   'fromMajor', f.from_major, 'toMajor', f.to_major))
                 from fx_month f
                 ${where ? sql`where ${where}` : sql``}), '[]'::json)`;
}

export function jsonRows(v: unknown): Record<string, unknown>[] {
  const raw: unknown = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

/** Solo nombre y SQLSTATE: nunca el mensaje, la query, los parámetros ni el userId. */
export function fxErrorCode(err: unknown): { name: string; code: string | undefined } {
  return { name: err instanceof Error ? err.name : typeof err, code: pgErrorCode(err) };
}

/** JSON de fx_month → FxTable; si el formato es inválido registra el error y devuelve tabla vacía. */
export function fxTableFromJson(v: unknown, tag: string): FxTable {
  try {
    const fxRows: FxMonthRow[] = jsonRows(v).map((f) => ({
      from: String(f.from),
      to: String(f.to),
      month: String(f.month),
      fromMajor: String(f.fromMajor),
      toMajor: String(f.toMajor),
    }));
    return buildFxTable(fxRows);
  } catch (err) {
    console.error(`[${tag}] Tasas con formato inválido; se usa el respaldo fijo.`, fxErrorCode(err));
    return buildFxTable([]);
  }
}
