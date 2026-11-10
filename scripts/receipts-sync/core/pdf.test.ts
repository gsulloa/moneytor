import assert from "node:assert/strict";
import { test } from "node:test";
import { pagesToRows } from "./pdf.ts";

test("pagesToRows concatena por página y ordena por y descendente", () => {
  const rows = pagesToRows([
    [
      { str: "p1 abajo", x: 10, y: 10 },
      { str: "p1 arriba", x: 10, y: 100 },
    ],
    [
      { str: "p2 abajo", x: 10, y: 5 },
      { str: "p2 arriba", x: 10, y: 90 },
    ],
  ]);
  assert.deepEqual(
    rows.map((r) => r.text),
    ["p1 arriba", "p1 abajo", "p2 arriba", "p2 abajo"],
  );
});
