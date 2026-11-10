import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import { buildHelp, parseCli, resolveSince } from "./args.ts";

const TODAY = "2026-11-10";

function usageError(argv: string[]) {
  assert.throws(
    () => parseCli(argv, TODAY),
    (e) => e instanceof BankSyncError && e.code === "usage",
  );
}

test("help en cualquier posición", () => {
  assert.deepEqual(parseCli(["--help"], TODAY), { kind: "help" });
  assert.deepEqual(parseCli(["-h"], TODAY), { kind: "help" });
  assert.deepEqual(parseCli(["mercadona", "--help"], TODAY), { kind: "help" });
  assert.match(buildHelp(), /--commit/);
});

test("auth", () => {
  assert.deepEqual(parseCli(["auth"], TODAY), { kind: "auth" });
  usageError(["auth", "--email", "x@y.cl"]);
});

test("errores de uso", () => {
  usageError([]);
  usageError(["mercadona"]);
  usageError(["mercadona", "--email", "no-es-email"]);
  usageError(["lidl", "--email", "x@y.cl"]);
  usageError(["mercadona", "--email", "x@y.cl", "--foo"]);
  usageError(["mercadona", "--email", "x@y.cl", "--since", "2026-13-01"]);
  usageError(["mercadona", "--email", "x@y.cl", "--since", "2026-11-05", "--until", "2026-11-01"]);
  usageError(["mercadona", "--email", "x@y.cl", "--until", "2026-11-11"]);
});

test("mercadona ok y límite de rango", () => {
  assert.deepEqual(parseCli(["mercadona", "--email", "x@y.cl"], TODAY), {
    kind: "run",
    merchant: "mercadona",
    email: "x@y.cl",
    since: null,
    until: TODAY,
    commit: false,
  });
  assert.deepEqual(parseCli(["mercadona", "--email", "x@y.cl", "--commit"], TODAY), {
    kind: "run",
    merchant: "mercadona",
    email: "x@y.cl",
    since: null,
    until: TODAY,
    commit: true,
  });
  // 366 días inclusivos: 2025-11-10 .. 2026-11-10
  assert.equal(
    parseCli(["mercadona", "--email", "x@y.cl", "--since", "2025-11-10"], TODAY).kind,
    "run",
  );
  usageError(["mercadona", "--email", "x@y.cl", "--since", "2025-11-09"]);
});

test("resolveSince", () => {
  assert.equal(
    resolveSince({ since: null, until: TODAY, latest: "2026-10-20", today: TODAY }),
    "2026-10-13",
  );
  assert.equal(resolveSince({ since: null, until: TODAY, latest: null, today: TODAY }), "2026-10-11");
  assert.equal(
    resolveSince({ since: null, until: "2026-06-30", latest: "2026-10-20", today: TODAY }),
    "2026-05-31",
  );
  assert.equal(
    resolveSince({ since: "2026-01-01", until: TODAY, latest: null, today: TODAY }),
    "2026-01-01",
  );
});
