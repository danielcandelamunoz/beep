import test from "node:test";
import assert from "node:assert/strict";
import { rank, type Entry, type HitKind, type PaletteIndex } from "../src/shell/center/palette-rank.ts";

function entry(kind: HitKind, title: string, id = title, detail = ""): Entry {
  return { kind, id, title, detail, keys: [title.toLowerCase()] };
}

function index(lists: Partial<PaletteIndex> = {}): PaletteIndex {
  return { actions: [], settings: [], code: [], projects: [], sessions: [], machines: [], ...lists };
}

const titles = (hits: Entry[]) => hits.map(h => h.title);

test("a prefix beats a word start, which beats a substring", () => {
  const settings = ["Prebrief", "Morning brief", "Brief review"].map(t => entry("setting", t));
  assert.deepEqual(titles(rank("bri", index({ settings }))), ["Brief review", "Morning brief", "Prebrief"]);
});

test("a later word start counts when an earlier match is inside a word", () => {
  const settings = [entry("setting", "Debrief or brief"), entry("setting", "Debrief")];
  assert.deepEqual(titles(rank("brief", index({ settings }))), ["Debrief or brief", "Debrief"]);
});

test("the best of an entry's keys is its tier, ties in list order", () => {
  const session = (title: string, ...keys: string[]) => ({ ...entry("agent_session", title), keys });
  const sessions = [session("Fix widget", "fix widget"), session("Sync", "sync", "widget"), session("Login", "widget login")];
  assert.deepEqual(titles(rank("widget", index({ sessions }))), ["Sync", "Login", "Fix widget"]);
});

test("the query is trimmed and case does not matter", () => {
  const machines = [entry("machine", "Build-Box")];
  assert.deepEqual(titles(rank("  BUILD ", index({ machines }))), ["Build-Box"]);
});

test("every match lists", () => {
  const projects = Array.from({ length: 20 }, (_, i) => entry("project", `acme/tea-${i}`));
  assert.equal(rank("tea", index({ projects })).length, 20);
});

test("repeated matches in a project title rank before siblings", () => {
  const siblings = Array.from({ length: 10 }, (_, i) => entry("project", `sample/tool-${i}`));
  const repeated = entry("project", "Sample/Sample");
  const hits = rank(" sample ", index({ projects: [...siblings, repeated], machines: [entry("machine", "sample")] }));
  assert.equal(hits[0].title, repeated.title);
  assert.equal(hits[0].top, true);
  assert.deepEqual(titles(hits.slice(1, 8)), titles(siblings.slice(0, 7)));
});

test("a stronger prefix match wins Top hit across groups, even with duplicate project keys", () => {
  const project = { ...entry("project", "sample/tool"), keys: ["sample/tool", "sample/tool"] };
  const hits = rank("sample", index({ projects: [project], machines: [entry("machine", "sample-sample")] }));
  assert.equal(hits[0].kind, "machine");
  assert.equal(hits[0].top, true);
});

test("nothing typed lists every session, then every action", () => {
  const actions = [entry("action", "Home"), entry("action", "Settings")];
  const projects = [entry("project", "acme/widget")];
  const sessions = Array.from({ length: 10 }, (_, i) => entry("agent_session", `Session ${i}`));
  const hits = rank("", index({ actions, projects, sessions }));
  assert.deepEqual(titles(hits), [...titles(sessions), "Home", "Settings"]);
  assert.ok(hits.slice(0, 10).every(hit => hit.recent));
});

test("matching sessions list newest first, prompt matches included", () => {
  const session = (title: string, last_activity: number) => ({ ...entry("agent_session", title), session: { last_activity } });
  const sessions = [session("Widget fix", 1), session("Old widget", 3)];
  const text = [{ ...session("Talked about widget", 2), keys: [] }];
  assert.deepEqual(titles(rank("widget", index({ sessions }), text)), ["Old widget", "Talked about widget", "Widget fix"]);
});

test("the top hit leads when several groups match, and lists once", () => {
  const hits = rank("acme", index({
    projects: [entry("project", "acme/widget")],
    code: [entry("code", "acme/widget PR")],
    machines: [entry("machine", "acme box")],
  }));
  assert.equal(hits[0].kind, "project");
  assert.equal(hits[0].top, true);
  assert.equal(hits.filter(h => h.top).length, 1);
  assert.equal(hits.filter(h => h.kind === "project").length, 1);
});

test("projects, machines and coding agents list before the rest", () => {
  const hits = rank("acme", index({
    actions: [entry("action", "New acme session")],
    settings: [entry("setting", "Acme look")],
    code: [entry("code", "acme/widget PR")],
    projects: [entry("project", "acme/widget")],
    sessions: [entry("agent_session", "Fix acme login")],
    machines: [entry("machine", "acme box")],
  }));
  assert.deepEqual(hits.map(h => h.kind), ["project", "machine", "agent_session", "code", "setting", "action"]);
});

test("no top hit from one group, or without a prefix match", () => {
  assert.ok(rank("morning", index({ settings: [entry("setting", "Morning brief")] })).every(h => !h.top));
  const noPrefix = index({ settings: [entry("setting", "A morning")], machines: [entry("machine", "the morning box")] });
  assert.ok(rank("morning", noPrefix).every(h => !h.top));
});

test("prompt matches join coding sessions, with an excerpt and the session to open", () => {
  const session = { machine_id: "build-box", id: "a", last_activity: 1 };
  const listed = { ...entry("agent_session", "Connection fixes", "build-box a", "Codex · widget"), session };
  const prompt = { ...listed, snippet: "Add a retry button" };
  const hits = rank("retry", index({ sessions: [listed] }), [prompt]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "agent_session");
  assert.equal(hits[0].session, session);
  assert.equal(hits[0].detail, prompt.detail);
  assert.equal(hits[0].snippet, prompt.snippet);
});

test("title and prompt hits deduplicate without merging other kinds with the same id", () => {
  const listed = entry("agent_session", "Retry fixes", "same", "Codex · widget");
  const prompt = { ...listed, snippet: "Add a retry button" };
  const project = entry("project", "Retry tools", "same");
  const hits = rank("retry", index({ sessions: [listed], projects: [project] }), [prompt]);
  assert.equal(hits.filter(hit => hit.kind === "agent_session").length, 1);
  assert.equal(hits.find(hit => hit.kind === "agent_session")?.detail, prompt.detail);
  assert.equal(hits.find(hit => hit.kind === "agent_session")?.snippet, prompt.snippet);
  assert.equal(hits.filter(hit => hit.kind === "project").length, 1);
  assert.equal(listed.detail, "Codex · widget");
});
