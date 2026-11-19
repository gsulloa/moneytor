import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_COUNTS,
  EVENT_PREFIX,
  formatEvent,
  parseEventLine,
  reviewFingerprint,
  summarizePlan,
} from "./events.ts";
import type { BankSyncEvent } from "./events.ts";
import type { SyncPlan } from "../../../src/lib/sync-engine/engine.ts";

test("result sin missingLinked (eventos antiguos) se interpreta como lista vacía", () => {
  const line =
    EVENT_PREFIX +
    JSON.stringify({
      v: 1,
      type: "result",
      provider: "bancochile",
      summary: {
        committed: false,
        counts: EMPTY_COUNTS,
        written: null,
        reviewFingerprints: [],
        unlinkedAccounts: 0,
      },
    });
  const ev = parseEventLine(line);
  assert.ok(ev && ev.type === "result");
  assert.deepEqual(ev.summary.missingLinked, []);
});

test("result sin balanceDiffs se interpreta como lista vacía y con huellas se conserva", () => {
  const mk = (extra: object) =>
    EVENT_PREFIX +
    JSON.stringify({
      v: 1,
      type: "result",
      provider: "bancochile",
      summary: {
        committed: true,
        counts: EMPTY_COUNTS,
        written: null,
        reviewFingerprints: [],
        unlinkedAccounts: 0,
        ...extra,
      },
    });
  const a = parseEventLine(mk({}));
  assert.ok(a && a.type === "result");
  assert.deepEqual(a.summary.balanceDiffs, []);
  const b = parseEventLine(mk({ balanceDiffs: ["abc"] }));
  assert.ok(b && b.type === "result");
  assert.deepEqual(b.summary.balanceDiffs, ["abc"]);
});

test("roundtrip de los 3 tipos de evento", () => {
  const events: BankSyncEvent[] = [
    { v: 1, type: "waiting_human", provider: "bancochile", kind: "second_factor", timeoutSec: 180 },
    {
      v: 1,
      type: "result",
      provider: "falabella",
      summary: {
        committed: true,
        counts: EMPTY_COUNTS,
        written: { importCreated: true, created: 2, linked: 0, transfers: 1, converted: 0 },
        reviewFingerprints: ["abc"],
        unlinkedAccounts: 0,
        missingLinked: [],
        warnings: [],
        balanceDiffs: [],
      },
    },
    { v: 1, type: "error", provider: null, code: "auth", exitCode: 10 },
  ];
  for (const e of events) {
    const line = formatEvent(e);
    assert.ok(line.startsWith(EVENT_PREFIX));
    assert.ok(!line.includes("\n"));
    assert.deepEqual(parseEventLine(line), e);
  }
});

test("líneas inválidas dan null", () => {
  assert.equal(parseEventLine("hola"), null);
  assert.equal(parseEventLine(`${EVENT_PREFIX}{`), null);
  assert.equal(
    parseEventLine(
      `${EVENT_PREFIX}{"v":2,"type":"error","provider":null,"code":"auth","exitCode":10}`,
    ),
    null,
  );
  assert.equal(
    parseEventLine(
      `${EVENT_PREFIX}{"v":1,"type":"waiting_human","provider":"nope","kind":"manual","timeoutSec":1}`,
    ),
    null,
  );
});

test("reviewFingerprint: determinista, 16 hex y distinta entre proveedores", () => {
  const a = reviewFingerprint("bancochile", "ref", "id1");
  assert.equal(a, reviewFingerprint("bancochile", "ref", "id1"));
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.notEqual(a, reviewFingerprint("falabella", "ref", "id1"));
});

test("summarizePlan deduplica y ordena", () => {
  const review = (ref: string, externalId: string) => ({
    kind: "review" as const,
    reason: "x",
    item: {
      account: { externalRef: ref },
      movement: { externalId, date: "2026-11-01", amountMinor: BigInt(-100), description: "D" },
    },
  });
  const plan = {
    actions: [review("r", "1"), review("r", "1"), review("r", "2"), review("r", "")],
    counts: EMPTY_COUNTS,
  } as unknown as SyncPlan;
  const fps = summarizePlan("bancochile", plan);
  assert.equal(fps.length, 3);
  assert.deepEqual(fps, [...fps].sort());
  assert.ok(fps.includes(reviewFingerprint("bancochile", "r", "1")));
  assert.ok(fps.includes(reviewFingerprint("bancochile", "r", "2026-11-01|-100|D")));
});
