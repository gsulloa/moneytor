import assert from "node:assert/strict";
import { test } from "node:test";
import { planSync } from "./engine.ts";
import type { LinkedAccount } from "./engine.ts";
import { renderPlanTable, renderProviderNotes, renderSummary, renderUncategorizedHint, renderUnlinked } from "./render.ts";
import { createRedactor } from "./sanitize.ts";

const A: LinkedAccount = {
  externalRef: "ref-A",
  accountId: "A",
  accountName: "Cuenta A",
  currency: "CLP",
  external: { ref: "ref-A", name: "Cuenta A", kind: "checking", currency: "CLP" },
};

test("la tabla queda alineada aunque la glosa se enmascare", () => {
  const movement = (externalId: string, description: string) => ({
    externalId,
    date: "2026-10-20",
    amountMinor: BigInt(1000),
    direction: "out" as const,
    description,
    status: "posted" as const,
  });
  const plan = planSync({
    range: { from: "2026-10-01", to: "2026-11-05" },
    includePending: false,
    items: [
      { account: A, movement: movement("m1", "TRANSFERENCIA A 12.345.678-9 J PEREZ") },
      { account: A, movement: movement("m2", "COMPRA X") },
    ],
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: () => ({ via: "respaldo", categoryId: null, name: "Por categorizar" }),
  });
  const r = createRedactor();
  r.addPii("Juana Pérez Soto");
  const out = renderPlanTable(plan, (s) => r.text(s));
  const lines = out.split("\n");
  const col = lines[0].indexOf("Detalle");
  assert.ok(col > 0);
  const rows = lines.slice(2);
  assert.equal(rows.length, 2);
  for (const [i, line] of rows.entries()) {
    assert.equal(line.indexOf(plan.actions[i].reason), col, line);
  }
  assert.ok(!out.includes("12.345.678-9"));
  assert.ok(!out.includes("PEREZ"));
});

test("el resumen menciona las conversiones en transferencia", () => {
  const counts = {
    create: 0,
    link: 0,
    transfer: 0,
    convert: 1,
    skipExisting: 0,
    skipPending: 0,
    skipInstallment: 0,
    adopted: 0,
    review: 0,
  };
  assert.match(renderSummary(counts, true), /1 convertidos en transferencia/);
  assert.match(renderSummary(counts, false), /1 por convertir en transferencia/);
});

test("renderUncategorizedHint", () => {
  assert.equal(renderUncategorizedHint(0, { hasRules: false, committed: false }), "");
  const one = renderUncategorizedHint(1, { hasRules: false, committed: false });
  assert.match(one, /1 movimiento quedaría/);
  assert.match(one, /rules\.example\.json/);
  const three = renderUncategorizedHint(3, { hasRules: true, committed: true });
  assert.match(three, /3 movimientos quedaron/);
  assert.match(three, /\/movimientos/);
});

test("renderUnlinked sin sugerida explica el criterio", () => {
  const out = renderUnlinked([
    {
      external: { ref: "r", name: "Tarjeta", kind: "credit_card", currency: "CLP" },
      reason: "sin enlace",
      suggestion: null,
    },
  ]);
  assert.match(out, /mismo tipo y moneda/);
});

test("renderProviderNotes lista fecha, resumen y motivo con el mask", () => {
  const mask = (s: string) => s.replace("Santander", "[x]");
  const out = renderProviderNotes(
    "Wise",
    [
      { date: "2025-07-10", summary: "1.800,00 EUR (2.160.000 CLP) · TRANSFER", reason: "sin detalle de Wise" },
      { date: null, summary: "algo Santander", reason: "monto cero" },
    ],
    mask,
  );
  assert.ok(out.startsWith("Wise: actividades que no se importaron automáticamente (no se escribió nada por ellas):"));
  assert.ok(out.includes("10-07-2025"));
  assert.ok(out.includes("sin fecha · algo [x]: monto cero"));
  assert.equal(renderProviderNotes("Wise", []), "");
});

test("renderSummary agrega adoptados solo si hay", () => {
  const base = {
    create: 0, link: 0, adopted: 0, transfer: 0, convert: 0,
    skipExisting: 0, skipPending: 0, skipInstallment: 0, review: 0,
  };
  assert.ok(!renderSummary(base, false).includes("adoptados"));
  assert.ok(renderSummary({ ...base, adopted: 2 }, true).endsWith("2 adoptados (ya guardados por otro proveedor; no se escribe)"));
});
