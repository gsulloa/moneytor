import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCodexOutput } from "./parse.ts";
import type { RefMaps } from "./prompt.ts";

const refs: RefMaps = {
  items: new Map([
    ["t1", { id: "tx-1", type: "expense" }],
    ["t2", { id: "tx-2", type: "expense" }],
    ["t3", { id: "tx-3", type: "income" }],
  ]),
  categories: new Map([
    ["c1", { id: "cat-1", kind: "expense", name: "Transporte" }],
    ["c2", { id: "cat-2", kind: "income", name: "Sueldo" }],
  ]),
};

const s = (over: Record<string, unknown>) => ({
  ref: "t1",
  categoryRef: "c1",
  confidence: "high",
  ownTransfer: false,
  reason: "ok",
  ...over,
});
const raw = (list: unknown[]) => JSON.stringify({ suggestions: list });

test("JSON inválido y forma inválida", () => {
  assert.equal(parseCodexOutput("nope", refs).ok, false);
  const { confidence: _c, ...missing } = s({});
  void _c;
  assert.equal(parseCodexOutput(raw([missing]), refs).ok, false);
  assert.equal(parseCodexOutput(raw([s({ extra: 1 })]), refs).ok, false);
});

test("descartes por ref, kind, inexistente y ownTransfer con categoría", () => {
  const r = parseCodexOutput(
    raw([
      s({ ref: "t99" }), // ref desconocida
      s({ ref: "t1" }), // ok
      s({ ref: "t1" }), // repetida
      s({ ref: "t2", categoryRef: "c2" }), // otro kind
      s({ ref: "t2", categoryRef: "c99" }), // inexistente/archivada
      s({ ref: "t2", ownTransfer: true }), // traspaso con categoría
    ]),
    refs,
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.suggestions.length, 1);
  assert.equal(r.suggestions[0].transactionId, "tx-1");
  assert.equal(r.suggestions[0].categoryId, "cat-1");
  assert.equal(r.discarded, 5);
});

test("reason se sanea: espacios, saltos, control y tope de 120", () => {
  const dirty = "  Pago\n  de\tNetflix\u0000\u202e  ";
  const r = parseCodexOutput(raw([s({ reason: dirty })]), refs);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.suggestions[0].reason, "Pago de Netflix");
  const long = parseCodexOutput(raw([s({ reason: "x".repeat(300) })]), refs);
  assert.ok(long.ok);
  if (long.ok) assert.equal(long.suggestions[0].reason.length, 120);
});

test("categoryRef null se acepta; traspaso propio sin categoría también", () => {
  const r = parseCodexOutput(
    raw([s({ categoryRef: null }), s({ ref: "t2", categoryRef: null, ownTransfer: true })]),
    refs,
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.suggestions[0].categoryId, null);
  assert.equal(r.suggestions[1].ownTransfer, true);
  assert.equal(r.discarded, 0);
});
