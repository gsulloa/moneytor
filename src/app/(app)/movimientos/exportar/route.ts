import type { NextRequest } from "next/server";
import { todayInTimeZone } from "@/lib/periods";
import {
  EXPORT_MAX_ROWS,
  buildTransactionsCsv,
  exportFileName,
  parseExportRange,
  previousMonthRange,
} from "@/lib/transactions-export";
import { requireUser } from "@/server/auth";
import { listTransactionsForExport } from "@/server/transactions";

function textError(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  const userId = await requireUser();
  const params = request.nextUrl.searchParams;
  const desde = params.get("desde");
  const hasta = params.get("hasta");

  let range;
  if (desde === null && hasta === null) {
    range = previousMonthRange(todayInTimeZone());
  } else {
    const result = parseExportRange(desde, hasta);
    if (!result.ok) return textError(400, result.error);
    range = result.range;
  }

  try {
    const rows = await listTransactionsForExport(userId, range);
    if (rows.length > EXPORT_MAX_ROWS) {
      return textError(
        400,
        "El rango tiene más de 10.000 movimientos. Elige un rango más corto.",
      );
    }
    return new Response(buildTransactionsCsv(rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${exportFileName(range)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error(err);
    return textError(500, "No pudimos generar la exportación. Intenta de nuevo.");
  }
}
