import assert from "node:assert/strict";
import { test } from "node:test";
import { playedMs } from "../src/stores/voice/playback.ts";

test("played time follows the clock", () => {
  assert.equal(playedMs(10, 510, 5_000), 500);
});

test("played time clamps to the scheduled audio", () => {
  assert.equal(playedMs(10, 9_000, 1_010), 1_000);
  assert.equal(playedMs(10, 5, 1_010), 0);
  assert.equal(playedMs(10, 100, 10), 0);
});
