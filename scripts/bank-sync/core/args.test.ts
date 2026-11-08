import assert from "node:assert/strict";
import { test } from "node:test";
import { findParamCollisions, parseCli, resolveCaptureDir, resolveRange } from "./args.ts";
import { BankSyncError } from "./errors.ts";

const TODAY = "2026-11-07";

test("resolveRange: defaults y límites", () => {
  assert.deepEqual(resolveRange({}, TODAY), {
    ok: true,
    range: { from: "2026-10-09", to: "2026-11-07" },
  });
});

test("resolveRange: errores", () => {
  // 365 días exactos (from = to - 364) ok; 366 error.
  assert.equal(resolveRange({ from: "2025-11-08", to: TODAY }, TODAY).ok, true);
  assert.equal(resolveRange({ from: "2025-11-07", to: TODAY }, TODAY).ok, false);
  assert.equal(resolveRange({ from: "2026-11-02", to: "2026-11-01" }, TODAY).ok, false);
  assert.equal(resolveRange({ to: "2026-11-08" }, TODAY).ok, false);
  assert.equal(resolveRange({ from: "2026-13-01" }, TODAY).ok, false);
});

test("resolveCaptureDir", () => {
  assert.equal(resolveCaptureDir(".bank-sync/x", "/repo"), "/repo/.bank-sync/x");
  assert.equal(resolveCaptureDir("/tmp/x", "/repo"), "/tmp/x");
  assert.throws(() => resolveCaptureDir("scripts/x", "/repo"), BankSyncError);
  assert.throws(() => resolveCaptureDir(".", "/repo"), BankSyncError);
});

test("parseCli", () => {
  assert.deepEqual(parseCli(["--help"], null, TODAY), { kind: "help", providerId: null });
  assert.deepEqual(parseCli(["fake", "--help"], [], TODAY), { kind: "help", providerId: "fake" });
  assert.throws(
    () => parseCli(["fake", "--email", "a@b.cl", "--nope"], [], TODAY),
    (e) => e instanceof BankSyncError && e.code === "usage",
  );
  assert.throws(
    () => parseCli(["fake"], [], TODAY),
    (e) => e instanceof BankSyncError && e.code === "usage",
  );
  assert.throws(() => parseCli(["nada", "--email", "a@b.cl"], [], TODAY), BankSyncError);
  assert.throws(() => parseCli(["fake", "--email", "no-es-email"], [], TODAY), BankSyncError);
  const ok = parseCli(
    ["fake", "--email", "a@b.cl", "--commit", "--file", "f.json"],
    [{ name: "file", flag: "--file", secret: false, required: true, description: "" }],
    TODAY,
  );
  assert.equal(ok.kind, "run");
  if (ok.kind === "run") {
    assert.equal(ok.common.commit, true);
    assert.equal(ok.providerValues.file, "f.json");
  }
});

test("parseCli: --relink", () => {
  const base = ["fake", "--email", "a@b.cl"];
  const on = parseCli([...base, "--relink"], [], TODAY);
  const off = parseCli(base, [], TODAY);
  assert.equal(on.kind === "run" && on.common.relink, true);
  assert.equal(off.kind === "run" && off.common.relink, false);
});

test("findParamCollisions detecta flags comunes y repetidos", () => {
  const spec = (flag: string) => ({ name: flag, flag, secret: false, required: false, description: "" });
  assert.deepEqual(findParamCollisions([spec("--email"), spec("--rut"), spec("--rut")]), [
    "--email",
    "--rut",
  ]);
  assert.deepEqual(findParamCollisions([spec("--rut")]), []);
});
