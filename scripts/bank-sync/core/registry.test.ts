import assert from "node:assert/strict";
import { test } from "node:test";
import { findParamCollisions } from "./args.ts";
import { PROVIDERS } from "./registry.ts";

test("el proveedor fake carga y sus flags no chocan", async () => {
  const loader = PROVIDERS.fake;
  assert.ok(loader);
  const provider = (await loader())();
  assert.equal(provider.id, "fake");
  assert.deepEqual(findParamCollisions(provider.params), []);
});
