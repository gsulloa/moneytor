import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSignedMoney } from "./money.ts";
import {
  previewValuation,
  rentabilityRanges,
  rentabilityText,
  valuationDiffMinor,
} from "./valuations.ts";

test("valuationDiffMinor: ganancia, pérdida y cero", () => {
  assert.equal(valuationDiffMinor(1_050_000, 1_000_000), 50_000);
  assert.equal(valuationDiffMinor(950_000, 1_000_000), -50_000);
  assert.equal(valuationDiffMinor(1_000_000, 1_000_000), 0);
});

test("rentabilityRanges: mes y año", () => {
  const a = rentabilityRanges("2026-02-14");
  assert.deepEqual(a.month, { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(a.year, { start: "2026-01-01", end: "2026-12-31" });
  assert.equal(rentabilityRanges("2028-02-29").month.end, "2028-02-29");
  assert.deepEqual(rentabilityRanges("2026-12-31").month, {
    start: "2026-12-01",
    end: "2026-12-31",
  });
});

test("previewValuation", () => {
  assert.deepEqual(previewValuation({ balanceMinor: 1_000_000, reportedMinor: 1_012_345 }), {
    diffMinor: 12_345,
    newBalanceMinor: 1_012_345,
  });
});

test("rentabilityText", () => {
  const t = rentabilityText({ monthMinor: 12345, yearMinor: -500 }, "CLP", "2026");
  assert.ok(t.includes(formatSignedMoney(12345, "CLP")));
  assert.ok(t.includes(formatSignedMoney(-500, "CLP")));
  assert.ok(t.includes("2026"));
  assert.ok(rentabilityText({ monthMinor: 0, yearMinor: 0 }, "CLP", "2026").includes("$0"));
});
