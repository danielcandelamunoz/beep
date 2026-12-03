import test from "node:test";
import assert from "node:assert/strict";
import { heldMessage, stopPending } from "../src/stores/agents/agentqueue.ts";

test("a stop clears when its turn ends between reads and a steer starts another", () => {
  const stop = { id: "session", turns: 3 };
  assert.equal(stopPending(stop, "session", true, 3), stop);
  assert.equal(stopPending(stop, "session", true, 4), null);
  assert.equal(stopPending(stop, "session", false, 3), null);
  assert.equal(stopPending(stop, "other", true, 3), null);
});

test("a message the node holds shows its words and the names of its pictures", () => {
  assert.deepEqual(heldMessage("look at this\n[Image: shot.png]\n[Image: b.jpg]"), { words: "look at this", names: ["shot.png", "b.jpg"] });
  assert.deepEqual(heldMessage("[Image: shot.png]"), { words: "", names: ["shot.png"] });
  assert.deepEqual(heldMessage("plain\nwords"), { words: "plain\nwords", names: [] });
});

