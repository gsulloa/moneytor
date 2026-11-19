import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_COUNTS } from "../core/events.ts";
import type { RunSummary } from "../core/events.ts";
import { decideOutcome, reviewNotification } from "./outcome.ts";
import type { ChildOutcome } from "./outcome.ts";

const REF = ".bank-sync/logs/2026-11-10.log";
const NEW_TEXT = (open: string, fresh: string) =>
  `${open} por revisar en la app (${fresh}). Ábrelos en /movimientos/por-revisar.`;

test("con revisiones abiertas apunta a la bandeja", () => {
  assert.equal(
    reviewNotification("bancochile", 2, 5, REF)?.message,
    NEW_TEXT("5 movimientos", "2 nuevos"),
  );
  assert.equal(
    reviewNotification("bancochile", 1, 1, REF)?.message,
    NEW_TEXT("1 movimiento", "1 nuevo"),
  );
});

test("sin openReviews (undefined, null o 0) queda el mensaje del log", () => {
  for (const open of [undefined, null, 0]) {
    assert.equal(
      reviewNotification("bancochile", 3, open, REF)?.message,
      `3 movimientos nuevos en revisión. Detalle en ${REF}.`,
    );
  }
});

test("sin huellas nuevas no notifica", () => {
  assert.equal(reviewNotification("bancochile", 0, 5, REF), null);
});

test("decideOutcome ok con openReviews usa el mensaje nuevo", () => {
  const result: RunSummary = {
    committed: true,
    counts: EMPTY_COUNTS,
    written: null,
    reviewFingerprints: ["a", "b"],
    unlinkedAccounts: 0,
    missingLinked: [],
    warnings: [],
    openReviews: 4,
  };
  const o: ChildOutcome = {
    provider: "bancochile",
    exitCode: 0,
    timedOut: false,
    aborted: false,
    result,
    errorCode: null,
  };
  const d = decideOutcome(o, ["a"], {
    now: new Date("2026-11-10T12:30:00.000Z"),
    logName: "2026-11-10.log",
  });
  assert.equal(d.notifications[0].message, NEW_TEXT("4 movimientos", "1 nuevo"));
});
