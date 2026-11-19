import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_COUNTS, formatEvent, parseEventLine } from "./events.ts";
import type { RunSummary } from "./events.ts";

const base: RunSummary = {
  committed: true,
  counts: EMPTY_COUNTS,
  written: null,
  reviewFingerprints: [],
  unlinkedAccounts: 0,
  missingLinked: [],
  warnings: [],
};
const parse = (summary: object) =>
  parseEventLine(formatEvent({ v: 1, type: "result", provider: "bancochile", summary } as never));

test("openReviews se conserva", () => {
  const e = parse({ ...base, openReviews: 3 });
  assert.equal(e?.type === "result" ? e.summary.openReviews : "x", 3);
});

test("sin openReviews queda undefined", () => {
  const e = parse(base);
  assert.equal(e?.type === "result" ? e.summary.openReviews : "x", undefined);
});

test("openReviews inválido invalida el evento", () => {
  assert.equal(parse({ ...base, openReviews: -1 }), null);
});
