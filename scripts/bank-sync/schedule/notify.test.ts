import assert from "node:assert/strict";
import { test } from "node:test";
import { appleScriptString, createNotifier, osascriptCmd } from "./notify.ts";
import { createFakeRunner } from "./test-helpers.ts";

test("appleScriptString escapa comillas y barras", () => {
  assert.equal(appleScriptString('a "b" \\ c'), '"a \\"b\\" \\\\ c"');
  assert.equal(appleScriptString("a\nb"), '"a b"');
});

test("osascriptCmd con y sin sonido", () => {
  assert.deepEqual(osascriptCmd({ title: "T", message: "M", sound: false }), {
    cmd: "/usr/bin/osascript",
    args: ["-e", 'display notification "M" with title "T"'],
  });
  assert.equal(
    osascriptCmd({ title: "T", message: "M", sound: true }).args[1],
    'display notification "M" with title "T" sound name "Glass"',
  );
});

test("createNotifier no lanza aunque falle", async () => {
  const errors: string[] = [];
  const bad = createNotifier(createFakeRunner(() => ({ code: 1 })), (m) => errors.push(m));
  await bad({ title: "T", message: "M", sound: false });
  assert.equal(errors.length, 1);
  const throwing = createNotifier(
    {
      async run() {
        throw new Error("boom");
      },
      async interactive() {
        return 0;
      },
    },
    (m) => errors.push(m),
  );
  await assert.doesNotReject(throwing({ title: "T", message: "M", sound: false }));
  assert.equal(errors.length, 2);
});
