import assert from "node:assert/strict";
import { test } from "node:test";
import type { CategoryRef } from "../../../src/lib/sync-engine/categorize.ts";
import { CodexError } from "./codex.ts";
import type { CodexRunner } from "./codex.ts";
import type { SuggestItem } from "./prompt.ts";
import { generateSuggestions } from "./generate.ts";

const cats: CategoryRef[] = [
  { id: "aaaaaaaa-0000-4000-8000-00000000000a", name: "Transporte", kind: "expense", archived: false },
];
const items: SuggestItem[] = [
  { id: "bbbbbbbb-0000-4000-8000-000000000001", type: "expense", note: "UBER TRIP", occurredAt: "2026-01-01" },
  { id: "bbbbbbbb-0000-4000-8000-000000000002", type: "expense", note: "METRO", occurredAt: "2026-01-02" },
  { id: "bbbbbbbb-0000-4000-8000-000000000003", type: "expense", note: "BUS", occurredAt: "2026-01-03" },
];
const input = { items, categories: cats, history: [], ownerName: null };

function counting(fn: CodexRunner) {
  const state = { calls: 0, prompts: [] as string[] };
  const runner: CodexRunner = async (req) => {
    state.calls++;
    state.prompts.push(req.prompt);
    return fn(req);
  };
  return { runner, state };
}

test("runner con ENOENT y timeout → ok:false sin lanzar", async () => {
  for (const kind of ["not_installed", "timeout"] as const) {
    const { runner } = counting(async () => {
      throw new CodexError(kind, `mensaje ${kind}`);
    });
    const r = await generateSuggestions(input, runner);
    assert.deepEqual(r, { ok: false, error: `mensaje ${kind}` });
  }
});

test("error inesperado no filtra el mensaje", async () => {
  const { runner } = counting(async () => {
    throw new Error("secreto");
  });
  const r = await generateSuggestions(input, runner);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(!r.error.includes("secreto"));
});

test("salida inválida → ok:false", async () => {
  const { runner } = counting(async () => "no es json");
  assert.equal((await generateSuggestions(input, runner)).ok, false);
});

test("caso feliz: una buena y una con ref desconocida; una sola llamada sin UUIDs", async () => {
  const { runner, state } = counting(async () =>
    JSON.stringify({
      suggestions: [
        { ref: "t1", categoryRef: "c1", confidence: "high", ownTransfer: false, reason: "Uber" },
        { ref: "t9", categoryRef: "c1", confidence: "low", ownTransfer: false, reason: "x" },
      ],
    }),
  );
  const r = await generateSuggestions(input, runner);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.suggestions.length, 1);
  assert.equal(r.suggestions[0].transactionId, items[0].id);
  assert.equal(r.discarded, 1);
  assert.equal(r.sent, 3);
  assert.equal(state.calls, 1);
  for (const it of items) assert.ok(!state.prompts[0].includes(it.id));
});

test("items vacíos: no se llama al runner", async () => {
  const { runner, state } = counting(async () => "{}");
  const r = await generateSuggestions({ ...input, items: [] }, runner);
  assert.ok(r.ok);
  assert.equal(state.calls, 0);
});
