import assert from "node:assert/strict";
import { test } from "node:test";
import { readUntilStable } from "./stable.ts";

function harness(reads: (string[] | null | Error)[]) {
  let t = 0;
  let i = 0;
  return {
    opts: {
      read: async (): Promise<string[] | null> => {
        const r = reads[Math.min(i++, reads.length - 1)];
        if (r instanceof Error) throw r;
        return r;
      },
      key: (v: string[]) => v.join("|"),
      stableMs: 2000,
      timeoutMs: 15000,
      everyMs: 500,
      sleep: async (ms: number) => void (t += ms),
      now: () => t,
    },
    elapsed: () => t,
  };
}

test("espera a que aparezca el producto tardío y recién ahí da por estable", async () => {
  const h = harness([["cc"], ["cc"], ["cc"], ["cc", "cmr"]]);
  const r = await readUntilStable(h.opts);
  assert.deepEqual(r.value, ["cc", "cmr"]);
  assert.equal(r.stable, true);
});

test("lectura constante: estable tras stableMs", async () => {
  const h = harness([["cc", "cmr"]]);
  const r = await readUntilStable(h.opts);
  assert.equal(r.stable, true);
  assert.equal(h.elapsed(), 2000);
});

test("ignora lecturas nulas y errores transitorios", async () => {
  const h = harness([null, new Error("navegando"), ["cc"]]);
  const r = await readUntilStable(h.opts);
  assert.deepEqual(r.value, ["cc"]);
  assert.equal(r.stable, true);
});

test("cambia siempre: al timeout devuelve la última lectura, no estable", async () => {
  let n = 0;
  const h = harness([["x"]]);
  const r = await readUntilStable({ ...h.opts, read: async () => [String(n++)] });
  assert.equal(r.stable, false);
  assert.ok(r.value !== null);
  assert.ok(h.elapsed() >= 15000);
});

test("sin lecturas válidas: value null", async () => {
  const h = harness([null]);
  const r = await readUntilStable(h.opts);
  assert.deepEqual(r, { value: null, stable: false });
});
