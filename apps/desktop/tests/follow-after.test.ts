import { answers, calls } from "./dom-env.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { feed, pollAgent } from "../src/parts/session/session-follow.ts";
import { transcripts, transcriptKey } from "../src/stores/agents/transcript-cache-state.ts";
import { AG, type AgentPage } from "../src/stores/agents/agents-state.ts";
import { setView } from "../src/stores/bar/core.ts";

const page = { session: { machine_id: "m1", machine_name: "build-box", id: "s1", agent: "codex", cwd: "/srv/project", status: "idle", external: false, question: null }, entries: [], earlier: 0, plan: [], error: null, queued: 0, turns: 0, usage: null } as AgentPage;
const follows = () => calls.filter(c => c.cmd === "agent_follow").map(c => c.args as { after: unknown });

test("a follow goes on from a cursor only when it has a fingerprint", () => {
  const o = { machine_id: "m1", agent: "codex", session: "s1" };
  calls.length = 0;
  transcripts.seed(transcriptKey(o), { page, cursor: { start: 0, next: 0, fingerprint: "" } });
  feed.follow(o);
  assert.equal(follows().at(-1)?.after, null);
  feed.clear();

  transcripts.delete(transcriptKey(o));
  const cursor = { start: 0, next: 3, fingerprint: "abc" };
  transcripts.seed(transcriptKey(o), { page, cursor });
  feed.follow(o);
  assert.deepEqual(follows().at(-1)?.after, cursor);
  feed.clear();
});

test("pollAgent reopens a live background follow whose cached transcript was evicted", async () => {
  const o = { machine_id: "m1", agent: "agy", session: "evicted-live" };
  const doc = globalThis.document as { visibilityState?: string };
  const prevVisibility = doc.visibilityState;
  doc.visibilityState = "visible";
  calls.length = 0;
  answers.agent_follow = new Promise(() => {});
  try {
    feed.follow(o);
    const first = calls.findLast(c => c.cmd === "agent_follow")?.args as { id: string; onEvent: { onmessage?: (u: unknown) => void } };
    first.onEvent.onmessage?.({
      kind: "snapshot",
      page: { ...page, session: { ...page.session, id: o.session, agent: "agy" }, entries: [{ kind: "agent", text: "ok" }] },
      cursor: { start: 0, next: 1, fingerprint: "f1" },
      resumed: false,
      modes: null,
      tasks: [],
    });
    assert.equal(feed.live(o), true);

    // Simulate cache eviction while the background reader stays open.
    transcripts.delete(transcriptKey(o));
    assert.equal(feed.live(o), true);

    setView("agent");
    AG.open = o;
    AG.sig = "";
    await pollAgent(true);

    const unfollowed = calls.filter(c => c.cmd === "agent_unfollow").map(c => (c.args as { id: string }).id);
    assert.ok(unfollowed.includes(first.id), "the orphaned reader is unfollowed");
    const allFollows = calls.filter(c => c.cmd === "agent_follow");
    assert.equal(allFollows.length, 2, "a fresh follow stream opens");
    assert.equal((allFollows[1].args as { after: unknown }).after, null);
  } finally {
    doc.visibilityState = prevVisibility;
    delete answers.agent_follow;
    AG.open = null;
    setView("agents");
    feed.clear();
    transcripts.delete(transcriptKey(o));
  }
});
