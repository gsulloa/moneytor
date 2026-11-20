import { sql, type SQL } from "drizzle-orm";

/** #118. `alias` = nombre SQL de la fila de `transactions` (constante del código). Fila no marcada como duplicado. */
export function notDuplicateSql(alias: string): SQL {
  return sql`${sql.identifier(alias)}.duplicate_of is null`;
}
