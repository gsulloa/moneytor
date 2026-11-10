import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { sha1Hex } from "./sha1.ts";

const samples = [
  "",
  "abc",
  "Transacción Ñ € 🙂",
  "a".repeat(55),
  "a".repeat(56),
  "a".repeat(63),
  "a".repeat(64),
  "a".repeat(65),
  "a".repeat(1000),
  "2026-11-03|-180000|DOMICILIACION IMPUESTO IRPF|1000|0",
];

for (const s of samples) {
  test(`sha1Hex coincide con node:crypto (${s.length} caracteres)`, () => {
    assert.equal(sha1Hex(s), createHash("sha1").update(s, "utf8").digest("hex"));
  });
}
