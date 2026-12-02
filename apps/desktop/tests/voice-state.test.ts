import test from "node:test";
import assert from "node:assert/strict";
import { assistantProgress, hideStyleTags, namedChat, parseVoiceChats, parseVoiceTarget, parseVoiceUpdate, rememberVoiceChat, replyText, resetsResponse, sameSessionKey, voiceReduce, voiceTargetLabel, VOICE_IDLE, type SessionKey, type VoiceUpdate, type VoiceView } from "../src/stores/voice/voice-state.ts";
import type { AgentEntry, AgentPage, AgentSession } from "../src/stores/agents/agents-state.ts";

const connecting: VoiceView = { ...VOICE_IDLE, phase: { kind: "connecting" } };
const step = (view: VoiceView, ...updates: VoiceUpdate[]) => updates.reduce(voiceReduce, view);

test("ready listens, audio speaks, turn_done listens again", () => {
  const listening = step(connecting, { kind: "ready" });
  assert.equal(listening.phase.kind, "listening");
  const speaking = step(listening, { kind: "agent_audio", pcmBase64: "AA==" });
  assert.equal(speaking.phase.kind, "speaking");
  assert.equal(step(speaking, { kind: "turn_done" }).phase.kind, "listening");
});

test("assistant and direct tools think, cancel leaves the phase", () => {
  const listening = step(connecting, { kind: "ready" });
  assert.deepEqual(step(listening, { kind: "tool_call", callId: "1", name: "ask_assistant", arguments: {} }).phase, { kind: "thinking", tool: null });
  assert.deepEqual(step(listening, { kind: "tool_call", callId: "2", name: "list_sessions", arguments: {} }).phase, { kind: "thinking", tool: "list_sessions" });
  assert.equal(step(listening, { kind: "tool_call", callId: "3", name: "cancel_assistant", arguments: {} }).phase.kind, "listening");
});

test("missing_key and error set their phases and survive closed", () => {
  const missing = step(connecting, { kind: "missing_key", provider: "openai" }, { kind: "closed" });
  assert.deepEqual(missing.phase, { kind: "missing_key", provider: "openai" });
  const failed = step(connecting, { kind: "error", message: "boom" }, { kind: "closed" });
  assert.deepEqual(failed.phase, { kind: "error", message: "boom" });
  assert.equal(step(step(connecting, { kind: "ready" }), { kind: "closed" }).phase.kind, "idle");
});

test("lines keep the last two and join deltas into the final text", () => {
  const view = step(connecting,
    { kind: "user_text", text: "hel", done: false },
    { kind: "user_text", text: "lo", done: false },
    { kind: "user_text", text: "hello", done: true });
  assert.deepEqual(view.lines, [{ id: 0, role: "user", text: "hello", done: true }]);

  const more = step(view,
    { kind: "agent_text", text: "hi", done: true },
    { kind: "user_text", text: "next", done: true });
  assert.deepEqual(more.lines.map(line => line.text), ["hi", "next"]);
});

test("a user transcript ending after the agent line began joins its own open line", () => {
  const view = step(connecting,
    { kind: "user_text", text: "hel", done: false },
    { kind: "agent_text", text: "Sure", done: false },
    { kind: "user_text", text: "hello", done: true });
  assert.deepEqual(view.lines.map(line => [line.role, line.text, line.done]), [["user", "hello", true], ["agent", "Sure", false]]);
});

test("user speech while speaking returns to listening", () => {
  const speaking = step(connecting, { kind: "ready" }, { kind: "agent_audio", pcmBase64: "AA==" });
  assert.equal(step(speaking, { kind: "user_speech_started" }).phase.kind, "listening");
});

const key = (n: number): SessionKey => ({ machine_id: "m", agent: "claude", session: `s${n}` });

test("rememberVoiceChat dedupes, puts newest first and caps at five", () => {
  let list: SessionKey[] = [];
  for (let n = 1; n <= 6; n++) list = rememberVoiceChat(list, key(n));
  assert.deepEqual(list.map(k => k.session), ["s6", "s5", "s4", "s3", "s2"]);
  assert.deepEqual(rememberVoiceChat(list, key(3)).map(k => k.session), ["s3", "s6", "s5", "s4", "s2"]);
});

test("parseVoiceChats drops junk", () => {
  assert.deepEqual(parseVoiceChats(null), []);
  assert.deepEqual(parseVoiceChats("nope"), []);
  assert.deepEqual(parseVoiceChats(JSON.stringify([key(1), { machine_id: 3 }])), [key(1)]);
});

test("parseVoiceUpdate validates", () => {
  assert.deepEqual(parseVoiceUpdate({ kind: "agent_audio", pcmBase64: "AA==" }), { kind: "agent_audio", pcmBase64: "AA==" });
  assert.deepEqual(parseVoiceUpdate({ kind: "missing_key", provider: "gemini" }), { kind: "missing_key", provider: "gemini" });
  assert.equal(parseVoiceUpdate({ kind: "missing_key", provider: "x" }), null);
  assert.equal(parseVoiceUpdate({ kind: "user_text", text: 1, done: true }), null);
  assert.equal(parseVoiceUpdate("ready"), null);
});

function page(status: string, entries: AgentEntry[], extra: Partial<AgentSession> = {}, error: string | null = null): AgentPage {
  const session: AgentSession = {
    machine_id: "m", machine_name: "M", id: "s", agent: "claude", title: null, cwd: "/", status, doing: null, started_at: 0, last_activity: 0,
    external: false, question: null, assistant: true, persona: null, ...extra,
  };
  return { session, plan: [], error, queued: 0, turns: 1, usage: null, entries, earlier: 0 };
}
const say = (kind: string, text: string, name: string | null = null): AgentEntry => ({ kind, text, tool: name ? { name, input: null, input_truncated: false, result: null, result_truncated: false } : null });
const asked = (id: number): AgentSession["question"] => ({ id, text: "Which one?", detail: null, options: [] });

test("assistantProgress waits out the old page, follows tools and finds the reply", () => {
  const old = [say("user", "q1"), say("agent", "old reply")];
  assert.equal(assistantProgress(page("idle", old), 2, false), null);
  assert.deepEqual(assistantProgress(page("working", [...old, say("user", "q2"), say("tool", "Run", "Bash")]), 2, false), { kind: "working", tool: "Bash" });
  assert.deepEqual(assistantProgress(page("idle", [...old, say("user", "q2"), say("tool", "Run", "Bash"), say("agent", "Done."), say("agent", "All set.")]), 2, true), { kind: "done", reply: "Done.\nAll set." });
});

test("assistantProgress reports a question and replyText words it", () => {
  const progress = assistantProgress(page("asking", [say("user", "q")], { question: asked(1) }), 0, false);
  assert.deepEqual(progress, { kind: "question", text: "Which one?" });
  if (!progress) throw new Error("no progress");
  assert.equal(replyText(progress), "Question from the assistant: Which one?");
  assert.equal(replyText({ kind: "done", reply: "x".repeat(3000) }).length, 2000);
});

test("a question from before the request does not resolve it", () => {
  const before = [say("user", "q1"), say("agent", "Which one?")];
  assert.equal(assistantProgress(page("asking", before, { question: asked(1) }), 2, false), null);
  assert.equal(assistantProgress(page("asking", before, { question: asked(1) }), 2, false, 1), null);
  // The answer's turn asks again: a new question counts.
  assert.deepEqual(assistantProgress(page("asking", before, { question: asked(2) }), 2, false, 1), { kind: "question", text: "Which one?" });
  // Once the request shows, the question counts.
  assert.deepEqual(assistantProgress(page("asking", [...before, say("user", "q2")], { question: asked(3) }), 2, false, 1), { kind: "question", text: "Which one?" });
});

test("an error from before the request does not resolve it", () => {
  const before = [say("user", "q1")];
  assert.equal(assistantProgress(page("idle", before, {}, "old failure"), 1, false), null);
  assert.deepEqual(assistantProgress(page("idle", [...before, say("user", "q2")], {}, "new failure"), 1, false), { kind: "done", reply: "new failure" });
});

test("a reply after the new user entry resolves", () => {
  const before = [say("user", "q1"), say("agent", "old")];
  assert.deepEqual(assistantProgress(page("idle", [...before, say("user", "q2"), say("agent", "new")]), 2, false), { kind: "done", reply: "new" });
});

test("a late user transcript while speaking does not start a new exchange", () => {
  const speaking = { kind: "speaking" } as const;
  const listening = { kind: "listening" } as const;
  assert.equal(resetsResponse(speaking, { kind: "user_text", text: "hi", done: true }), false);
  assert.equal(resetsResponse(listening, { kind: "user_text", text: "hi", done: true }), true);
  assert.equal(resetsResponse(speaking, { kind: "user_speech_started" }), true);
  assert.equal(resetsResponse(speaking, { kind: "tool_call", callId: "1", name: "x", arguments: {} }), true);
  assert.equal(resetsResponse(speaking, { kind: "agent_audio", pcmBase64: "AA==" }), false);
});

test("agent lines drop expressive tags, user lines keep them", () => {
  assert.equal(hideStyleTags("[happy] Hey there!"), "Hey there!");
  assert.equal(hideStyleTags("Ok. [laughs] Sure [whispers] now"), "Ok. Sure now");
  assert.equal(hideStyleTags("use a[0] index and [1] item"), "use a[0] index and [1] item");
  assert.equal(hideStyleTags("[happy][excited] hi"), "hi");
  assert.equal(hideStyleTags("Ok.[laughs] Sure"), "Ok. Sure");
  assert.equal(hideStyleTags("Ok.[laughs]"), "Ok.");
  assert.equal(hideStyleTags("see [docs](http://x) and [A] or [x]"), "see [docs](http://x) and [A] or [x]");
  const agent = step(connecting, { kind: "agent_text", text: "[hap", done: false }, { kind: "agent_text", text: "py] Hey", done: false });
  assert.equal(agent.lines[0]?.text, "Hey");
  const user = step(connecting, { kind: "user_text", text: "[happy] hi", done: true });
  assert.equal(user.lines[0]?.text, "[happy] hi");
});

test("remembered chats never keep a start id", () => {
  const raw = JSON.stringify([
    { machine_id: "m", agent: "claude", session: "start:7f3a" },
    { machine_id: "m", agent: "claude", session: "s1" },
  ]);
  assert.deepEqual(parseVoiceChats(raw), [{ machine_id: "m", agent: "claude", session: "s1" }]);
});

test("a start follows only the session its own start became", () => {
  const key = { machine_id: "m", agent: "claude", session: "start:1" };
  const started = (start: string) => ({ start, session: { machine_id: "m", agent: "claude", id: "s9" } });
  assert.deepEqual(namedChat(key, started("start:1")), { machine_id: "m", agent: "claude", session: "s9" });
  assert.equal(namedChat(key, started("start:2")), null);
});

test("parseVoiceTarget validates and formats bound chat labels", () => {
  assert.equal(parseVoiceTarget(null), null);
  assert.equal(parseVoiceTarget({ machine_id: "m", agent: "codex" }), null);
  const target = parseVoiceTarget({ machine_id: "m", agent: "codex", session: "s1", title: "  Fix bug ", machine_name: "build-box" });
  assert.deepEqual(target, { machine_id: "m", agent: "codex", session: "s1", title: "Fix bug", machine_name: "build-box" });
  if (!target) throw new Error("expected target");
  assert.equal(voiceTargetLabel(target), "Fix bug · build-box");
  assert.equal(voiceTargetLabel({ ...target, title: null }), "codex · build-box");
  assert.equal(sameSessionKey(target, { machine_id: "m", agent: "codex", session: "s1" }), true);
  assert.equal(sameSessionKey(target, { machine_id: "m", agent: "codex", session: "s2" }), false);
});
