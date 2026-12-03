import { test } from "node:test";
import assert from "node:assert/strict";
import { clockLine } from "../src/stores/machines/clock-state.ts";

test("clockLine names the size and the side", () => {
  assert.equal(clockLine(-120_000), "Clock is 2 min behind");
  assert.equal(clockLine(7_200_000), "Clock is 2 h ahead");
  assert.equal(clockLine(5_000), "Clock is 5 s ahead");
  assert.equal(clockLine(-3 * 86_400_000), "Clock is 3 d behind");
});
