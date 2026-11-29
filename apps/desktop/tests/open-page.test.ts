import test from "node:test";
import assert from "node:assert/strict";
import type { AgentPage, AgentRow } from "../src/stores/agents/agents-state.ts";
import { adoptKeptPage, appendEntry, clearQuestion, currentPage, openPage, openingPage, refreshUnfollowedPage, removeEntry, setPageSession } from "../src/stores/agents/open-page.ts";

const session = { machine_id: "m1", machine_name: "build-box", id: "s1", agent: "codex", cwd: "/srv/project", status: "idle", external: false, question: null } as AgentRow;
const held: AgentPage = { session, plan: [], entries: [{ kind: "agent", text: "hello" }], earlier: 0, error: null, queued: 0, queued_messages: [], turns: 0, usage: null };

test("the open page never changes the page it opened on", () => {
  openPage(session, held);
  const mine = { kind: "user", text: "sent" };
  appendEntry(mine);
  assert.equal(currentPage()?.entries.length, 2);
  removeEntry(mine);
  appendEntry(mine);
  setPageSession({ ...session, status: "working" });
  clearQuestion();
  assert.equal(currentPage()?.session.status, "working");
  assert.deepEqual(held.entries.map(en => en.text), ["hello"]);
  assert.equal(held.session.status, "idle");
});

test("reviving an ended session clears its ending error", () => {
  const ended = { ...session, status: "ended" as const };
  openPage(ended, { ...held, session: ended, error: "the agent exited" });
  setPageSession({ ...ended });
  assert.equal(currentPage()?.error, "the agent exited");

  setPageSession({ ...session, status: "starting" });
  assert.equal(currentPage()?.session.status, "starting");
  assert.equal(currentPage()?.error, null);
});

test("opening discards an empty starting kept log and refreshes unfollowed status", () => {
  const starting = { ...session, status: "starting" };
  const emptyStarting: AgentPage = { ...held, session: starting, entries: [] };

  // Evicted from `transcripts` while a background reader stayed open: an empty `"starting"` DOM log
  // must neither keep `"starting"` over `"idle"` nor report `live: true`.
  const reopened = openingPage(session, emptyStarting, null, true);
  assert.deepEqual(reopened, { held: null, live: false });
  openPage(session, reopened.held);
  assert.equal(currentPage()?.session.status, "idle");
  assert.equal(currentPage()?.entries.length, 0);

  // A kept log with entries keeps its rows while taking the current row's status and clearing stale steers.
  const staleWorking: AgentPage = {
    ...held,
    session: { ...session, status: "working", question: { id: 1, text: "Allow?", detail: null, options: [] } },
    queued: 1,
    queued_messages: ["stale"],
  };
  const fromLog = openingPage({ ...session, cwd: "", status: "idle" }, staleWorking, null, true);
  assert.equal(fromLog.live, false);
  assert.equal(fromLog.held?.session.status, "idle");
  assert.equal(fromLog.held?.session.cwd, "/srv/project");
  assert.equal(fromLog.held?.session.question, null);
  assert.deepEqual(fromLog.held?.queued_messages, []);
  assert.deepEqual(fromLog.held?.entries.map(en => en.text), ["hello"]);

  // A live cached page keeps its exact object and joins earlier kept-log history when present.
  const liveDirect = openingPage(session, emptyStarting, held, true);
  assert.equal(liveDirect.live, true);
  assert.equal(liveDirect.held, held);

  const olderLog: AgentPage = { ...held, entries: [{ kind: "user", text: "first" }, { kind: "agent", text: "hello" }], earlier: 0 };
  const newerCached: AgentPage = { ...held, session: { ...session, status: "working" }, entries: [{ kind: "agent", text: "hello" }, { kind: "agent", text: "world" }], earlier: 1 };
  const joined = openingPage(session, olderLog, newerCached, true);
  assert.equal(joined.live, true);
  assert.equal(joined.held?.session.status, "working");
  assert.deepEqual(joined.held?.entries.map(en => en.text), ["first", "hello", "world"]);
});

test("adopting a disk page keeps earlier rows, preserves notice metadata, and refreshes unfollowed status", () => {
  const olderShown: AgentPage = {
    ...held,
    session: { ...session, cwd: "", status: "idle" },
    entries: [{ kind: "user", text: "first" }, { kind: "agent", text: "hello" }],
    earlier: 0,
  };
  openPage(olderShown.session, olderShown);

  const keptOnDisk: AgentPage = {
    ...held,
    session: { ...session, status: "ended" },
    entries: [{ kind: "agent", text: "hello" }, { kind: "agent", text: "done" }],
    earlier: 1,
    error: "exited",
    queued: 1,
    queued_messages: ["stale steer"],
  };
  adoptKeptPage(keptOnDisk);
  assert.equal(currentPage()?.session.status, "idle");
  assert.equal(currentPage()?.session.cwd, "/srv/project");
  assert.equal(currentPage()?.error, null);
  assert.deepEqual(currentPage()?.queued_messages, []);
  assert.deepEqual(currentPage()?.entries.map(en => en.text), ["first", "hello", "done"]);

  openPage({ ...session, status: "working" }, { ...held, session: { ...session, status: "working" }, queued: 1, queued_messages: ["queued"] });
  refreshUnfollowedPage({ ...session, status: "idle" });
  assert.equal(currentPage()?.session.status, "idle");
  assert.deepEqual(currentPage()?.queued_messages, []);

  // A disk page saved after a stale opening row keeps the disk page's newer status.
  const staleRow = { ...session, status: "working", last_activity: 10 };
  openPage(staleRow, null);
  adoptKeptPage({ ...held, session: { ...held.session, status: "idle", last_activity: 20 } });
  assert.equal(currentPage()?.session.status, "idle");
});
