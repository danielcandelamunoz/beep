import { test } from "node:test";
import assert from "node:assert/strict";
import { waitLine } from "../src/stores/agents/waiting-state.ts";

test("waitLine counts one kind", () => {
  assert.deepEqual(waitLine([{ target: { kind: "command" }, title: "Run tests", start: 5 }]),
    { label: "Waiting for 1 command", title: "Run tests", start: 5, target: { kind: "command" } });
  assert.equal(waitLine([{ target: { kind: "subagent", at: 3 }, title: "A", start: 1 }, { target: { kind: "subagent", at: 7 }, title: "B", start: 2 }])?.label, "Waiting for 2 subagents");
});

test("waitLine counts both kinds and names the oldest", () => {
  const line = waitLine([
    { target: { kind: "command" }, title: "Run tests", start: 30 },
    { target: { kind: "subagent", at: 4 }, title: "Upgrade all deps", start: 10 },
    { target: { kind: "subagent", at: 9 }, title: "Check docs", start: 20 },
  ]);
  assert.deepEqual(line, { label: "Waiting for 2 subagents and 1 command", title: "Upgrade all deps", start: 10, target: { kind: "subagent", at: 4 } });
});
