import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { ReviewRowInput } from "../../../src/lib/sync-reviews.ts";
import { openReviewsCountSql, resolveReviewsSql, upsertReviewsSql } from "./reviews.ts";

const dialect = new PgDialect();
const row = (over: Partial<ReviewRowInput> = {}): ReviewRowInput => ({
  accountId: "11111111-1111-4111-8111-111111111111",
  externalId: "ext-1",
  occurredAt: "2026-11-10",
  amountMinor: 50000,
  currency: "CLP",
  description: "TRANSFERENCIA A PRUEBA",
  entryType: "expense",
  direction: "out",
  reasonCode: "counterpart_manual",
  reasonText: "motivo",
  candidateIds: ["22222222-2222-4222-8222-222222222222"],
  ...over,
});

test("upsert: conflicto, descartadas y filtro por usuario, todo parametrizado", () => {
  const rows = [row()];
  const { sql: q, params } = dialect.sqlToQuery(upsertReviewsSql("u-1", "bancochile", rows));
  assert.ok(q.includes("on conflict (user_id, account_id, external_id)"));
  assert.ok(q.includes("when r.resolution = 'dismissed'"));
  assert.ok(q.includes("a.user_id = $"));
  assert.ok(!q.includes("u-1"));
  assert.ok(!q.includes("TRANSFERENCIA"));
  assert.ok(params.includes("u-1"));
  assert.ok(params.includes("bancochile"));
  const json = params.find((p) => typeof p === "string" && p.startsWith("["));
  assert.deepEqual(JSON.parse(String(json)), [
    {
      account_id: rows[0].accountId,
      external_id: "ext-1",
      occurred_at: "2026-11-10",
      amount_minor: 50000,
      currency: "CLP",
      description: "TRANSFERENCIA A PRUEBA",
      entry_type: "expense",
      direction: "out",
      reason_code: "counterpart_manual",
      reason_text: "motivo",
      candidate_ids: rows[0].candidateIds,
    },
  ]);
});

test("resolve: lote JSON y resolución como parámetros", () => {
  const { sql: q, params } = dialect.sqlToQuery(
    resolveReviewsSql("u-1", "linked", ["acc-uuid|ext-1"]),
  );
  assert.ok(q.includes("r.user_id = $"));
  assert.ok(q.includes("r.resolved_at is null"));
  assert.ok(params.includes("linked"));
  assert.ok(params.includes('[{"account_id":"acc-uuid","external_id":"ext-1"}]'));
});

test("resolve: el externalId puede contener |", () => {
  const { params } = dialect.sqlToQuery(resolveReviewsSql("u-1", "created", ["acc|a|b"]));
  assert.ok(params.includes('[{"account_id":"acc","external_id":"a|b"}]'));
});

test("conteo filtra por usuario", () => {
  const { sql: q, params } = dialect.sqlToQuery(openReviewsCountSql("u-1"));
  assert.ok(q.includes("user_id = $"));
  assert.deepEqual(params, ["u-1"]);
});
