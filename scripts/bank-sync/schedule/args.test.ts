import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../core/errors.ts";
import { buildScheduleHelp, parseScheduleArgs } from "./args.ts";

const usageErr = (e: unknown) => e instanceof BankSyncError && e.code === "usage";

test("subcomandos", () => {
  assert.deepEqual(parseScheduleArgs([]), { kind: "help" });
  assert.deepEqual(parseScheduleArgs(["--help"]), { kind: "help" });
  assert.deepEqual(parseScheduleArgs(["status"]), { kind: "status" });
  assert.deepEqual(parseScheduleArgs(["run"]), { kind: "run" });
  assert.deepEqual(parseScheduleArgs(["run-now", "--no-notify", "--dry-run"]), {
    kind: "run-now",
    noNotify: true,
    dryRun: true,
  });
  assert.deepEqual(parseScheduleArgs(["uninstall", "--forget-credentials"]), {
    kind: "uninstall",
    forgetCredentials: true,
    dryRun: false,
  });
  assert.deepEqual(parseScheduleArgs(["resume", "falabella"]), {
    kind: "resume",
    provider: "falabella",
  });
  assert.deepEqual(parseScheduleArgs(["install", "-h"]), { kind: "help" });
});

test("install: opciones", () => {
  assert.deepEqual(
    parseScheduleArgs([
      "install",
      "--email",
      "a@b.cl",
      "--at",
      "07:00",
      "--providers",
      "falabella",
      "--keep-days",
      "7",
      "--dry-run",
    ]),
    {
      kind: "install",
      options: {
        email: "a@b.cl",
        at: "07:00",
        providers: ["falabella"],
        keepDays: 7,
        headful: [],
        headless: [],
        onceDaily: null,
        dryRun: true,
      },
    },
  );
  const bare = parseScheduleArgs(["install"]);
  assert.equal(bare.kind === "install" && bare.options.email, null);
});

test("errores de uso", () => {
  assert.throws(() => parseScheduleArgs(["nada"]), usageErr);
  assert.throws(() => parseScheduleArgs(["resume", "nope"]), usageErr);
  assert.throws(() => parseScheduleArgs(["resume"]), usageErr);
  assert.throws(() => parseScheduleArgs(["install", "--keep-days", "0"]), usageErr);
  assert.throws(() => parseScheduleArgs(["install", "--keep-days", "91"]), usageErr);
  assert.throws(() => parseScheduleArgs(["install", "--providers", "nope"]), usageErr);
  assert.throws(() => parseScheduleArgs(["status", "--nope"]), usageErr);
});

test("la ayuda lista los 5 subcomandos y omite run", () => {
  const h = buildScheduleHelp();
  for (const s of ["install", "uninstall", "status", "run-now", "resume"]) assert.ok(h.includes(s));
  assert.ok(!/^\s+run\s/m.test(h));
});

test("install: --headful / --headless", () => {
  const r = parseScheduleArgs(["install", "--headful", "bancochile, falabella"]);
  assert.equal(r.kind, "install");
  if (r.kind === "install") {
    assert.deepEqual(r.options.headful, ["bancochile", "falabella"]);
    assert.deepEqual(r.options.headless, []);
  }
  const h = parseScheduleArgs(["install", "--headless", "falabella"]);
  if (h.kind === "install") assert.deepEqual(h.options.headless, ["falabella"]);
  assert.throws(() => parseScheduleArgs(["install", "--headful", "nope"]), usageErr);
  assert.throws(() => parseScheduleArgs(["install", "--headless", ""]), usageErr);
  assert.throws(
    () => parseScheduleArgs(["install", "--headful", "falabella", "--headless", "falabella"]),
    usageErr,
  );
});

test("install: santander-es agendable pero no admite --headless", () => {
  const ok = parseScheduleArgs(["install", "--providers", "santander-es"]);
  assert.ok(ok.kind === "install" && ok.options.providers?.[0] === "santander-es");
  assert.throws(() => parseScheduleArgs(["install", "--headless", "santander-es"]), usageErr);
});

test("install: wise agendable, --once-daily y sin --headless", () => {
  const onceDaily = (args: string[]) => {
    const r = parseScheduleArgs(["install", ...args]);
    return r.kind === "install" ? r.options.onceDaily : undefined;
  };
  assert.deepEqual(onceDaily(["--once-daily", "wise"]), ["wise"]);
  assert.deepEqual(onceDaily(["--once-daily", "none"]), []);
  assert.equal(onceDaily([]), null);
  assert.throws(() => parseScheduleArgs(["install", "--once-daily", "nope"]), usageErr);
  const ok = parseScheduleArgs(["install", "--providers", "wise"]);
  assert.ok(ok.kind === "install" && ok.options.providers?.[0] === "wise");
  assert.throws(() => parseScheduleArgs(["install", "--headless", "wise"]), usageErr);
});
