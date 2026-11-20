import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDuplicateGroups,
  duplicateGroupKey,
  normalizeDuplicateNote,
  pickKeeper,
  planDuplicateResolution,
  rowAction,
  type DuplicateCandidateRow,
  type DuplicateGroupRowFull,
} from "./duplicates.ts";
import { balanceDelta, countedMinor, type LedgerRow } from "./reversals.ts";

let seq = 0;
const row = (over: Partial<DuplicateCandidateRow> = {}): DuplicateCandidateRow => {
  seq += 1;
  return {
    id: `id-${String(seq).padStart(3, "0")}`,
    accountId: "acc-1",
    accountName: "Banco",
    currency: "CLP",
    type: "expense",
    amountMinor: 12990,
    occurredAt: "2026-10-12",
    note: "Cafe Test",
    source: null,
    hasExternalId: false,
    categoryId: null,
    categoryName: null,
    hasReceipt: false,
    createdRank: seq,
    ...over,
  };
};
const full = (over: Partial<DuplicateGroupRowFull> = {}): DuplicateGroupRowFull => ({
  ...row(),
  transferGroupId: null,
  reversalGroupId: null,
  duplicateOf: null,
  ...over,
});
const none: ReadonlySet<string> = new Set();

test("normalizeDuplicateNote iguala acentos, mayúsculas y sufijos (n)", () => {
  assert.equal(normalizeDuplicateNote("Café  Ñuñoa (2)"), normalizeDuplicateNote("CAFE NUNOA"));
  assert.equal(normalizeDuplicateNote("X (2) (3)"), normalizeDuplicateNote("x"));
  assert.equal(normalizeDuplicateNote(null), "");
  assert.equal(normalizeDuplicateNote("  "), "");
  assert.match(normalizeDuplicateNote("COMPRA (ADICIONAL)"), /\(ADICIONAL\)/);
  assert.notEqual(normalizeDuplicateNote("CUOTA 2"), normalizeDuplicateNote("CUOTA"));
});

test("buildDuplicateGroups: misma fecha y a 1 día agrupan; a 2 días no", () => {
  assert.equal(buildDuplicateGroups([row(), row()], none).total, 1);
  assert.equal(buildDuplicateGroups([row(), row({ occurredAt: "2026-10-13" })], none).total, 1);
  assert.equal(buildDuplicateGroups([row(), row({ occurredAt: "2026-10-14" })], none).total, 0);
});

test("buildDuplicateGroups: cuenta, tipo o monto distintos no agrupan", () => {
  assert.equal(buildDuplicateGroups([row(), row({ accountId: "acc-2" })], none).total, 0);
  assert.equal(buildDuplicateGroups([row(), row({ type: "income" })], none).total, 0);
  assert.equal(buildDuplicateGroups([row(), row({ amountMinor: 5000 })], none).total, 0);
});

test("buildDuplicateGroups: sufijo (2) agrupa", () => {
  const r = buildDuplicateGroups([row({ note: "Cafe Test" }), row({ note: "CAFE TEST (2)" })], none);
  assert.equal(r.total, 1);
  assert.equal(r.groups[0].rows.length, 2);
});

test("buildDuplicateGroups: agrupa por ancla (lun-mar-mié → [lun, mar])", () => {
  const lun = row({ occurredAt: "2026-10-12" });
  const mar = row({ occurredAt: "2026-10-13" });
  const mie = row({ occurredAt: "2026-10-14" });
  const r = buildDuplicateGroups([mie, mar, lun], none);
  assert.equal(r.total, 1);
  assert.deepEqual(r.groups[0].ids, [lun.id, mar.id]);
});

test("buildDuplicateGroups: descartado no aparece", () => {
  const a = row();
  const b = row();
  const dismissed = new Set([duplicateGroupKey([b.id, a.id])]);
  const r = buildDuplicateGroups([a, b], dismissed);
  assert.equal(r.total, 0);
  assert.equal(r.groups.length, 0);
});

test("buildDuplicateGroups: shown limita groups pero no total", () => {
  const rows = [
    row({ amountMinor: 100 }),
    row({ amountMinor: 100 }),
    row({ amountMinor: 200 }),
    row({ amountMinor: 200 }),
  ];
  const r = buildDuplicateGroups(rows, none, 1);
  assert.equal(r.groups.length, 1);
  assert.equal(r.total, 2);
});

test("duplicateGroupKey no depende del orden y es sha1 hex", () => {
  const k = duplicateGroupKey(["b", "a", "c"]);
  assert.equal(k, duplicateGroupKey(["c", "b", "a"]));
  assert.match(k, /^[0-9a-f]{40}$/);
});

test("pickKeeper: ticket, luego categorizada, luego la creada primero", () => {
  const plain = row({ createdRank: 1 });
  const cat = row({ createdRank: 5, categoryId: "c1", categoryName: "Comida" });
  const porCat = row({ createdRank: 2, categoryId: "c2", categoryName: "Por categorizar" });
  const receipt = row({ createdRank: 9, hasReceipt: true });
  assert.equal(pickKeeper([plain, cat, receipt]), receipt.id);
  assert.equal(pickKeeper([plain, cat]), cat.id);
  assert.equal(pickKeeper([porCat, cat]), cat.id);
  assert.equal(pickKeeper([porCat, plain]), plain.id);
  const early = row({ createdRank: 1 });
  const late = row({ createdRank: 2 });
  assert.equal(pickKeeper([late, early]), early.id);
});

test("rowAction: sobrante con external_id se marca, sin él se borra", () => {
  assert.equal(rowAction({ id: "a", hasExternalId: true }, "k"), "mark");
  assert.equal(rowAction({ id: "a", hasExternalId: false }, "k"), "delete");
  assert.equal(rowAction({ id: "k", hasExternalId: true }, "k"), "keep");
});

test("planDuplicateResolution: caso válido y rechazos", () => {
  const a = full({ createdRank: 1 });
  const b = full({ createdRank: 2, hasExternalId: true });
  const ok = planDuplicateResolution([a, b]);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.keeperId, a.id);
    assert.deepEqual(
      ok.items.map((i) => i.role),
      ["keep", "mark"],
    );
  }
  assert.equal(planDuplicateResolution([a, full({ reversalGroupId: "g" })]).ok, false);
  assert.equal(planDuplicateResolution([a, full({ duplicateOf: "x" })]).ok, false);
  assert.equal(planDuplicateResolution([a, full({ amountMinor: 1 })]).ok, false);
  assert.equal(planDuplicateResolution([a, full({ occurredAt: "2026-10-14" })]).ok, false);
  assert.equal(planDuplicateResolution([a]).ok, false);
});

test("countedMinor y balanceDelta devuelven 0 para filas marcadas", () => {
  const l: LedgerRow = {
    id: "x",
    type: "expense",
    transferDirection: null,
    amountMinor: 500,
    occurredAt: "2026-10-12",
    categoryId: null,
    reversalGroupId: null,
    duplicateOf: "y",
  };
  assert.equal(countedMinor(l, new Map()), BigInt(0));
  assert.equal(balanceDelta(l), BigInt(0));
});
