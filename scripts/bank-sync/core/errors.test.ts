import assert from "node:assert/strict";
import { test } from "node:test";
import { markReported, wasReported } from "./errors.ts";

test("markReported / wasReported", () => {
  const e = new Error("x");
  markReported(e);
  assert.equal(wasReported(e), true);
  assert.equal(wasReported(new Error("x")), false);
  assert.equal(wasReported("texto"), false);
  assert.doesNotThrow(() => markReported(null));
});
