import test from "node:test";
import assert from "node:assert/strict";
import { endedToday, stretchOf, travelled } from "../src/stores/center/lanes-state.ts";

test("Done today keeps sessions that ended since local midnight, the latest first", () => {
  const now = new Date(2026, 10, 12, 15).getTime(), hour = 3600_000;
  const sessions = [
    { id: "yesterday", status: "ended", last_activity: now - 16 * hour },
    { id: "early", status: "ended", last_activity: now - 14 * hour },
    { id: "late", status: "ended", last_activity: now - hour },
    { id: "idle", status: "idle", last_activity: now },
  ];
  assert.deepEqual(endedToday(sessions, now).map(s => s.id), ["late", "early"]);
});

test("only a card that moved travels, from where it was", () => {
  const before = new Map([["a", { x: 0, y: 40 }], ["b", { x: 300, y: 40 }], ["gone", { x: 0, y: 140 }]]);
  const after = new Map([["a", { x: 300, y: 140 }], ["b", { x: 300, y: 40 }], ["new", { x: 0, y: 40 }]]);
  assert.deepEqual([...travelled(before, after)], [["a", { dx: -300, dy: -100 }]]);
});


test("stretchOf groups a finished turn by local day", () => {
  const now = new Date(2026, 11, 13, 15, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).getTime();
  assert.equal(stretchOf(now - 60_000, now), "hour");
  assert.equal(stretchOf(at(13, 1), now), "today");
  assert.equal(stretchOf(at(12, 23), now), "yesterday");
  assert.equal(stretchOf(at(12, 0), now), "yesterday");
  assert.equal(stretchOf(at(11, 23), now), "week");
  assert.equal(stretchOf(at(6, 0), now), "week");
  assert.equal(stretchOf(at(5, 23), now), "older");
});
