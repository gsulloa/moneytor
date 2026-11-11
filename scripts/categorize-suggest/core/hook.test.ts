import assert from "node:assert/strict";
import { test } from "node:test";
import type { CategoryRef } from "../../../src/lib/sync-engine/categorize.ts";
import type { SyncPlan } from "../../../src/lib/sync-engine/engine.ts";
import type { ScriptDb } from "../../bank-sync/core/db.ts";
import { CodexError } from "./codex.ts";
import type { CodexRunner } from "./codex.ts";
import { runPostSyncSuggestions } from "./hook.ts";
import type { PostSyncInput } from "./hook.ts";

const cats: CategoryRef[] = [
  { id: "aaaaaaaa-0000-4000-8000-00000000000a", name: "Transporte", kind: "expense", archived: false },
];

function plan(via: "respaldo" | "historial"): SyncPlan {
  return {
    creates: [
      {
        accountId: "acc",
        currency: "CLP",
        type: "expense",
        amountMinor: 1000,
        occurredAt: "2026-01-15",
        note: "UBER TRIP",
        externalId: "e1",
        category:
          via === "respaldo"
            ? { via: "respaldo", categoryId: null, name: "Por categorizar" }
            : { via: "historial", categoryId: cats[0].id, name: "Transporte" },
      },
    ],
  } as unknown as SyncPlan;
}

function setup(over: Partial<PostSyncInput> = {}) {
  const lines: string[] = [];
  let calls = 0;
  const runner: CodexRunner = async () => {
    calls++;
    return JSON.stringify({
      suggestions: [
        { ref: "t1", categoryRef: "c1", confidence: "high", ownTransfer: false, reason: "Viaje" },
      ],
    });
  };
  const input: PostSyncInput = {
    db: {} as ScriptDb,
    userId: "u",
    commit: false,
    noSuggest: false,
    env: {},
    plan: plan("respaldo"),
    categories: cats,
    history: [],
    out: (t) => lines.push(t),
    mask: (s) => s,
    ...over,
  };
  return { input, lines, runner, calls: () => calls };
}

const findOwnerName = async () => null;

test("--no-suggest, MONEYTOR_SUGGEST=0 y sin respaldo: no se llama al runner", async () => {
  for (const over of [
    { noSuggest: true },
    { env: { MONEYTOR_SUGGEST: "0" } },
    { plan: plan("historial") },
  ] as Partial<PostSyncInput>[]) {
    const s = setup(over);
    await runPostSyncSuggestions(s.input, { runner: s.runner, findOwnerName });
    assert.equal(s.calls(), 0);
  }
});

test("dry-run con Codex no instalado: resuelve y avisa", async () => {
  const s = setup();
  const runner: CodexRunner = async () => {
    throw new CodexError("not_installed", "Codex CLI no está instalado.");
  };
  await runPostSyncSuggestions(s.input, { runner, findOwnerName });
  assert.ok(s.lines[0].startsWith("AVISO: No se generaron propuestas"));
});

test("commit con error inesperado: resuelve y no filtra el mensaje", async () => {
  const s = setup({ commit: true });
  await runPostSyncSuggestions(s.input, {
    runner: s.runner,
    suggestPending: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(s.lines.length, 1);
  assert.ok(s.lines[0].startsWith("AVISO:"));
  assert.ok(s.lines[0].includes("error inesperado"));
  assert.ok(!s.lines[0].includes("boom"));
});

test("dry-run feliz: imprime la tabla", async () => {
  const s = setup();
  await runPostSyncSuggestions(s.input, { runner: s.runner, findOwnerName });
  assert.equal(s.calls(), 1);
  assert.ok(s.lines[0].includes("Transporte"));
  assert.ok(s.lines[1].startsWith("Propuestas de categoría (ensayo"));
});
