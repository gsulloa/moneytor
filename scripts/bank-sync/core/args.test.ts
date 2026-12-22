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
  const wise = parseCli(["wise", "--email", "a@b.cl", "--launch-chrome"], [], TODAY);
  assert.equal(wise.kind === "run" && wise.common.launchChrome, true);
  const off = parseCli(base, [], TODAY);
  assert.equal(on.kind === "run" && on.common.relink, true);
  assert.equal(off.kind === "run" && off.common.relink, false);
});

test("parseCli: --json-events", () => {
  const base = ["fake", "--email", "a@b.cl"];
  const on = parseCli([...base, "--json-events"], [], TODAY);
  const off = parseCli(base, [], TODAY);
  assert.equal(on.kind === "run" && on.common.jsonEvents, true);
  assert.equal(off.kind === "run" && off.common.jsonEvents, false);
});

test("parseCli: --no-suggest", () => {
  const base = ["fake", "--email", "a@b.cl"];
  const on = parseCli([...base, "--no-suggest"], [], TODAY);
  const off = parseCli(base, [], TODAY);
  assert.equal(on.kind === "run" && on.common.noSuggest, true);
  assert.equal(off.kind === "run" && off.common.noSuggest, false);
});

test("findParamCollisions detecta flags comunes y repetidos", () => {
  const spec = (flag: string) => ({ name: flag, flag, secret: false, required: false, description: "" });
  assert.deepEqual(findParamCollisions([spec("--email"), spec("--rut"), spec("--rut")]), [
    "--email",
    "--rut",
  ]);
  assert.deepEqual(findParamCollisions([spec("--rut")]), []);
  assert.deepEqual(findParamCollisions([spec("--connect")]), ["--connect"]);
});

test("parseCli: --connect", () => {
  const base = ["fake", "--email", "a@b.cl"];
  const connectOf = (argv: string[]) => {
    const r = parseCli(argv, null, TODAY);
    assert.equal(r.kind, "run");
    return r.kind === "run" ? r.common.connect : undefined;
  };
  const isUsage = (e: unknown) => e instanceof BankSyncError && e.code === "usage";
  assert.equal(connectOf(base), null);
  assert.equal(connectOf([...base, "--connect"]), "http://127.0.0.1:9222");
  assert.equal(connectOf(["fake", "--connect", "--email", "a@b.cl"]), "http://127.0.0.1:9222");
  assert.equal(connectOf([...base, "--connect", "9333"]), "http://127.0.0.1:9333");
  assert.throws(() => parseCli([...base, "--connect", "http://10.0.0.2:9222"], null, TODAY), isUsage);
  assert.throws(() => parseCli([...base, "--connect", "--headful"], null, TODAY), isUsage);
  assert.throws(() => parseCli([...base, "--connect", "--save-session"], null, TODAY), isUsage);
  assert.deepEqual(parseCli(["fake", "--connect", "--help"], null, TODAY), {
    kind: "help",
    providerId: "fake",
  });
});

test("parseCli: --launch-chrome", () => {
  const base = ["santander-es", "--email", "a@b.cl"];
  const on = parseCli([...base, "--launch-chrome"], [], TODAY);
  assert.equal(on.kind === "run" && on.common.launchChrome, true);
  assert.equal(on.kind === "run" && on.common.connect, null);
  const off = parseCli(base, [], TODAY);
  assert.equal(off.kind === "run" && off.common.launchChrome, false);
  const usage = (e: unknown) => e instanceof BankSyncError && e.code === "usage";
  assert.throws(() => parseCli(["fake", "--email", "a@b.cl", "--launch-chrome"], [], TODAY), usage);
  for (const extra of [["--connect"], ["--headful"], ["--save-session"]]) {
    assert.throws(() => parseCli([...base, "--launch-chrome", ...extra], [], TODAY), usage);
  }
  const spec = (flag: string) => ({ name: flag, flag, secret: false, required: false, description: "" });
  assert.deepEqual(findParamCollisions([spec("--launch-chrome")]), ["--launch-chrome"]);
});

test("parseCli: fromExplicit", () => {
  const withFrom = parseCli(["fake", "--email", "a@b.cl", "--from", "2026-11-01"], [], TODAY);
  const without = parseCli(["fake", "--email", "a@b.cl"], [], TODAY);
  assert.equal(withFrom.kind === "run" && withFrom.common.fromExplicit, true);
  assert.equal(without.kind === "run" && without.common.fromExplicit, false);
});
