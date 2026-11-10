import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BankSyncError,
  codeForExitCode,
  EXIT_CODES,
  exitCodeFor,
  markReported,
  wasReported,
} from "./errors.ts";

test("markReported / wasReported", () => {
  const e = new Error("x");
  markReported(e);
  assert.equal(wasReported(e), true);
  assert.equal(wasReported(new Error("x")), false);
  assert.equal(wasReported("texto"), false);
  assert.doesNotThrow(() => markReported(null));
});

test("exitCodeFor y codeForExitCode", () => {
  assert.equal(exitCodeFor(new BankSyncError("auth", "x")), 10);
  assert.equal(exitCodeFor(new BankSyncError("usage", "x")), 2);
  assert.equal(exitCodeFor(new Error("x")), 1);
  assert.equal(codeForExitCode(11), "blocked");
  assert.equal(codeForExitCode(23), "locked");
  assert.equal(codeForExitCode(15), "antibot");
  assert.equal(exitCodeFor(new BankSyncError("antibot", "x")), 15);
  assert.equal(codeForExitCode(0), "ok");
  assert.equal(codeForExitCode(130), "interrupted");
  assert.equal(codeForExitCode(99), "unexpected");
  assert.equal(codeForExitCode(null), "unexpected");
});

test("códigos network y partial", () => {
  assert.equal(exitCodeFor(new BankSyncError("network", "x")), 16);
  assert.equal(exitCodeFor(new BankSyncError("partial", "x")), 24);
  assert.equal(codeForExitCode(16), "network");
  assert.equal(codeForExitCode(24), "partial");
});

test("EXIT_CODES no repite valores", () => {
  const values = Object.values(EXIT_CODES);
  assert.equal(new Set(values).size, values.length);
});
