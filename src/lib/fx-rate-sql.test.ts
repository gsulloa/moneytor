import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { fxRateCtes } from "../db/fx-rate-sql.ts";

const dialect = new PgDialect();

test("la rama de tickets excluye movimientos marcados como duplicado", () => {
  const { sql: q } = dialect.sqlToQuery(fxRateCtes("u-1", "2026-11-30"));
  const tickets = q.slice(q.indexOf("from receipts r"), q.indexOf("fx_ok as"));
  assert.ok(tickets.includes('"t".duplicate_of is null'));
});

test("la rama de transferencias no cambia", () => {
  const { sql: q } = dialect.sqlToQuery(fxRateCtes("u-1", "2026-11-30"));
  assert.ok(!q.slice(0, q.indexOf("union all")).includes("duplicate_of"));
});

test("userId y fecha van parametrizados", () => {
  const { sql: q, params } = dialect.sqlToQuery(fxRateCtes("u-1", "2026-11-30"));
  assert.ok(!q.includes("u-1"));
  assert.ok(!q.includes("2026-11-30"));
  assert.ok(params.includes("u-1"));
  assert.ok(params.includes("2026-11-30"));
});
