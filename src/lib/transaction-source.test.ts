import assert from "node:assert/strict";
import { test } from "node:test";
import { sourceLabel } from "./transaction-source.ts";

test("sourceLabel", () => {
  assert.equal(sourceLabel(null), null);
  assert.equal(sourceLabel("bank-sync:wise"), "Wise");
  assert.equal(sourceLabel("import:santander-es"), "Santander España (archivo)");
  assert.equal(sourceLabel("import:otro"), "otro (archivo)");
  assert.equal(sourceLabel("import:"), null);
});
