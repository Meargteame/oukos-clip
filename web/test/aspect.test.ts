import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAspect } from "../src/config.ts";

test("parseAspect reads w:h and falls back to 9:16", () => {
  assert.deepEqual(parseAspect("1:1"), { w: 1, h: 1 });
  assert.deepEqual(parseAspect("16:9"), { w: 16, h: 9 });
  assert.deepEqual(parseAspect("9:16"), { w: 9, h: 16 });
  assert.deepEqual(parseAspect("garbage"), { w: 9, h: 16 });
  assert.deepEqual(parseAspect("0:0"), { w: 9, h: 16 });
});
