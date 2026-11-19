import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReconciliation,
  formatDayMonth,
  previewAdjustment,
  reconciliationSourceLabel,
  snapshotBalanceMinor,
} from "./balance-reconciliation.ts";

const B = (n: number) => BigInt(n);

test("snapshotBalanceMinor: balance tal cual", () => {
  assert.equal(snapshotBalanceMinor({ kind: "balance", balanceMinor: B(1234567) }), B(1234567));
  assert.equal(snapshotBalanceMinor({ kind: "balance", balanceMinor: B(-5000) }), B(-5000));
});

test("snapshotBalanceMinor: tarjeta", () => {
  assert.equal(snapshotBalanceMinor({ kind: "card", usedMinor: B(150000) }), B(-150000));
  assert.equal(
    snapshotBalanceMinor({
      kind: "card",
      usedMinor: B(0),
      availableMinor: B(105000),
      limitMinor: B(100000),
    }),
    B(5000),
  );
  assert.equal(
    snapshotBalanceMinor({
      kind: "card",
      usedMinor: B(40000),
      availableMinor: B(100000),
      limitMinor: B(100000),
    }),
    B(-40000),
  );
  assert.equal(
    snapshotBalanceMinor({ kind: "card", usedMinor: B(40000), availableMinor: B(10) }),
    B(-40000),
  );
  assert.equal(snapshotBalanceMinor({ kind: "card", usedMinor: B(-3000) }), B(3000));
});

test("buildReconciliation", () => {
  const r = buildReconciliation({
    asOf: "2026-11-16",
    source: "bank-sync:fake",
    bankMinor: 990000,
    appAtAsOfMinor: 1000000,
  });
  assert.deepEqual(r, {
    asOf: "2026-11-16",
    source: "bank-sync:fake",
    bankMinor: 990000,
    appMinor: 1000000,
    diffMinor: 10000,
  });
  assert.equal(
    buildReconciliation({ asOf: null, source: null, bankMinor: null, appAtAsOfMinor: null }),
    null,
  );
  assert.equal(
    buildReconciliation({ asOf: "2026-11-16", source: "manual", bankMinor: 5, appAtAsOfMinor: null }),
    null,
  );
  assert.equal(
    buildReconciliation({ asOf: "2026-11-16", source: "manual", bankMinor: 5, appAtAsOfMinor: 5 })
      ?.diffMinor,
    0,
  );
});

test("previewAdjustment: modo snapshot", () => {
  const p = previewAdjustment({
    mode: "snapshot",
    initialMinor: 0,
    balanceMinor: 500000,
    bankMinor: 480000,
    appAtAsOfMinor: 490000,
  });
  assert.equal(p.newInitialMinor, -10000);
  assert.equal(p.newBalanceMinor, 490000);
  assert.equal(p.newBalanceMinor - p.newInitialMinor, p.oldBalanceMinor - p.oldInitialMinor);
});

test("previewAdjustment: modo manual", () => {
  const p = previewAdjustment({
    mode: "manual",
    initialMinor: 1000,
    balanceMinor: 21000,
    realMinor: 25000,
  });
  assert.equal(p.newInitialMinor, 5000);
  assert.equal(p.newBalanceMinor, 25000);
  assert.equal(p.newBalanceMinor - p.newInitialMinor, p.oldBalanceMinor - p.oldInitialMinor);
});

test("formatDayMonth y etiqueta de fuente", () => {
  assert.equal(formatDayMonth("2026-11-16"), "16-11");
  assert.equal(reconciliationSourceLabel("manual"), "Saldo ingresado");
  assert.equal(reconciliationSourceLabel("bank-sync:falabella"), "Banco");
});
