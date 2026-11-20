import { eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { getDb } from "./index";
import { accountValuations } from "./schema";

/** Σ ajustes de valorización de una cuenta hasta una fecha (inclusive). Escalar correlacionado; 0 si no hay. */
export function valuationsUpToSql(userId: string, accountId: SQL | AnyColumn, asOf: SQL | AnyColumn): SQL {
  return sql`(select coalesce(sum(av.amount_minor), 0)::bigint from account_valuations av
    where av.user_id = ${userId}::uuid and av.account_id = ${accountId} and av.occurred_at <= ${asOf})`;
}

/** Agregado por cuenta: total, cantidad, Σ del mes y Σ del año (rangos inclusivos "YYYY-MM-DD"). */
export function valuationTotalsSubquery(
  userId: string,
  ranges: { month: { start: string; end: string }; year: { start: string; end: string } },
  alias: string,
) {
  const v = accountValuations;
  return getDb()
    .select({
      accountId: v.accountId,
      total: sql<string>`sum(${v.amountMinor})`.as("v_total"),
      count: sql<number>`count(*)::int`.as("v_count"),
      month: sql<string>`sum(case when ${v.occurredAt} between ${ranges.month.start}::date and ${ranges.month.end}::date then ${v.amountMinor} else 0 end)`.as(
        "v_month",
      ),
      year: sql<string>`sum(case when ${v.occurredAt} between ${ranges.year.start}::date and ${ranges.year.end}::date then ${v.amountMinor} else 0 end)`.as(
        "v_year",
      ),
    })
    .from(v)
    .where(eq(v.userId, userId))
    .groupBy(v.accountId)
    .as(alias);
}
