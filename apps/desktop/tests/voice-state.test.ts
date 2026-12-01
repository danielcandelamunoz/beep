import test from "node:test";
import assert from "node:assert/strict";
import { assistantProgress, parseVoiceChats, parseVoiceUpdate, rememberVoiceChat, replyText, voiceReduce, VOICE_IDLE, type SessionKey, type VoiceUpdate, type VoiceView } from "../src/stores/voice/voice-state.ts";
import type { AgentEntry, AgentPage } from "../src/stores/agents/agents-state.ts";

const connecting: VoiceView = { ...VOICE_IDLE, phase: { kind: "connecting" } };
const step = (view: VoiceView, ...updates: VoiceUpdate[]) => updates.reduce(voiceReduce, view);

test("ready listens, audio speaks, turn_done listens again", () => {
  const listening = step(connecting, { kind: "ready" });
  assert.equal(listening.phase.kind, "listening");
  const speaking = step(listening, { kind: "agent_audio", pcmBase64: "AA==" });
  assert.equal(speaking.phase.kind, "speaking");
  assert.equal(step(speaking, { kind: "turn_done" }).phase.kind, "listening");
});

test("ask_assistant thinks, other tools leave the phase", () => {
  const listening = step(connecting, { kind: "ready" });
  assert.deepEqual(step(listening, { kind: "tool_call", callId: "1", name: "ask_assistant", arguments: {} }).phase, { kind: "thinking", tool: null });
  assert.equal(step(listening, { kind: "tool_call", callId: "1", name: "cancel_assistant", arguments: {} }).phase.kind, "listening");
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
  assert.deepEqual(view.lines, [{ role: "user", text: "hello", done: true }]);

  const more = step(view,
    { kind: "agent_text", text: "hi", done: true },
    { kind: "user_text", text: "next", done: true });
  assert.deepEqual(more.lines.map(line => line.text), ["hi", "next"]);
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

function page(status: string, entries: AgentEntry[], extra: Partial<AgentPage["session"]> = {}, earlier = 0): AgentPage {
  const session = { machine_id: "m", machine_name: "M", id: "s", agent: "claude", cwd: null, status, external: false, doing: null, question: null, ...extra } as unknown as AgentPage["session"];
  return { session, plan: [], error: null, queued: 0, turns: 1, usage: null, entries, earlier };
}
const say = (kind: string, text: string, name: string | null = null): AgentEntry => ({ kind, text, tool: name ? { name, input: null, input_truncated: false, result: null, result_truncated: false } : null });

test("assistantProgress waits out the old page, follows tools and finds the reply", () => {
  const old = [say("user", "q1"), say("agent", "old reply")];
  assert.equal(assistantProgress(page("idle", old), 2, false), null);
  assert.deepEqual(assistantProgress(page("working", [...old, say("user", "q2"), say("tool", "Run", "Bash")]), 2, false), { kind: "working", tool: "Bash" });
  assert.deepEqual(assistantProgress(page("idle", [...old, say("user", "q2"), say("tool", "Run", "Bash"), say("agent", "Done."), say("agent", "All set.")]), 2, true), { kind: "done", reply: "Done.\nAll set." });
});

test("assistantProgress reports a question and replyText words it", () => {
  const asking = assistantProgress(page("asking", [say("user", "q")], { question: { id: 1, text: "Which one?", detail: null, options: [] } }), 0, false);
  assert.deepEqual(asking, { kind: "question", text: "Which one?" });
  assert.equal(replyText(asking!), "Question from the assistant: Which one?");
  assert.equal(replyText({ kind: "done", reply: "x".repeat(3000) }).length, 2000);
});
