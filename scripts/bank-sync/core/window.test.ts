import assert from "node:assert/strict";
import { test } from "node:test";
import { sinceLastImportRange } from "./window.ts";

const RANGE = { from: "2026-11-09", to: "2026-12-08" };

test("--from explícito manda", () => {
  const w = sinceLastImportRange({ range: RANGE, fromExplicit: true, lastImported: "2026-12-01" });
  assert.deepEqual(w.range, RANGE);
  assert.equal(w.reason, "--from explícito");
});

test("sin movimientos importados: ventana por defecto", () => {
  const w = sinceLastImportRange({ range: RANGE, fromExplicit: false, lastImported: null });
  assert.deepEqual(w.range, RANGE);
  assert.match(w.reason, /sin movimientos importados/);
});

test("último importado menos 3 días", () => {
  const w = sinceLastImportRange({ range: RANGE, fromExplicit: false, lastImported: "2026-12-01" });
  assert.deepEqual(w.range, { from: "2026-11-28", to: "2026-12-08" });
  assert.equal(w.reason, "último movimiento importado el 01-12-2026 menos 3 días");
});

test("borde de mes/año", () => {
  const w = sinceLastImportRange({
    range: { from: "2025-12-01", to: "2026-01-05" },
    fromExplicit: false,
    lastImported: "2026-01-02",
  });
  assert.equal(w.range.from, "2025-12-30");
});

test("tope de 365 días incluido to", () => {
  const to = "2026-12-08";
  const exact = sinceLastImportRange({ range: RANGE, fromExplicit: false, lastImported: "2025-12-12" });
  // to - 364 = 2025-12-09; último - 3 = 2025-12-09 → sin recorte
  assert.equal(exact.range.from, "2025-12-09");
  assert.match(exact.reason, /menos 3 días/);
  const capped = sinceLastImportRange({ range: RANGE, fromExplicit: false, lastImported: "2024-01-10" });
  assert.deepEqual(capped.range, { from: "2025-12-09", to });
  assert.match(capped.reason, /tope de 365 días/);
});

test("último importado posterior a --to", () => {
  const w = sinceLastImportRange({
    range: { from: "2026-10-01", to: "2026-10-31" },
    fromExplicit: false,
    lastImported: "2026-12-01",
  });
  assert.deepEqual(w.range, { from: "2026-10-31", to: "2026-10-31" });
  assert.match(w.reason, /posterior a --to/);
});
