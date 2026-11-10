import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlanRow } from "./plan.ts";
import { renderSummary, renderTable } from "./render.ts";

const base = { storeCode: "4567", totalMinor: 1234, currency: "EUR", lines: 3, detail: "" };

test("renderTable con una fila de cada acción", () => {
  const rows: PlanRow[] = [
    { ...base, action: "create", date: "2026-01-05" },
    { ...base, action: "skip:existing", date: "2026-01-06" },
    { ...base, action: "skip:duplicado", date: "2026-01-07" },
    {
      action: "review",
      date: "2026-01-08",
      storeCode: null,
      totalMinor: null,
      currency: null,
      lines: null,
      detail: "x".repeat(200),
    },
  ];
  const t = renderTable(rows);
  assert.ok(t.includes("12,34"));
  assert.ok(t.includes("create"));
  assert.ok(t.includes("skip:existing"));
  assert.ok(t.includes("skip:duplicado"));
  assert.ok(t.includes("review: xxx"));
  assert.ok(t.includes("…"));
  assert.ok(t.split("\n").at(-1)?.includes("—"));
  assert.ok(!t.includes("x".repeat(100)));
});

test("renderTable vacío y resumen", () => {
  assert.equal(renderTable([]), "No se encontraron tickets en el rango.");
  const s = renderSummary({
    counts: { create: 1, existing: 2, duplicate: 3, review: 4 },
    messages: 9,
    skipped: 1,
    since: "2026-01-01",
    until: "2026-01-31",
  });
  assert.ok(s.includes("01-01-2026 a 31-01-2026"));
  assert.ok(s.includes("Dry-run: no se escribió nada."));
});
