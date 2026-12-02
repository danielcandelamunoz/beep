// The pure parts of a voice session: what its updates do to the view, the chats it
// remembers and how the assistant's transcript reads as progress.
import type { AgentPage, OpenAgent } from "../agents/agents-state.ts";
import { isStarting } from "../agents/starting-state.ts";

/// A coding-agent chat the voice talks to.
export type SessionKey = OpenAgent;

/// An open chat that the voice window is bound to directly.
export interface VoiceTarget extends SessionKey {
  title: string | null;
  machine_name: string | null;
}

export type VoiceProvider = "openai" | "gemini" | "elevenlabs";

export type VoicePhase =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "listening" }
  | { kind: "thinking"; tool: string | null }
  | { kind: "speaking" }
  | { kind: "missing_key"; provider: VoiceProvider }
  | { kind: "error"; message: string };

export interface VoiceLine {
  /// Counts up from the first line of the session, so a line keeps its key as older ones leave.
  id: number;
  role: "user" | "agent";
  text: string;
  /// False while the transcript still grows.
  done: boolean;
}

export interface VoiceView {
  phase: VoicePhase;
  /// The last two lines, oldest first.
  lines: readonly VoiceLine[];
  session: SessionKey | null;
  /// Set when opened from a specific chat to drive it directly.
  target: VoiceTarget | null;
  muted: boolean;
}

export const VOICE_IDLE: VoiceView = { phase: { kind: "idle" }, lines: [], session: null, target: null, muted: false };

/// What `voice_start` answers with.
export interface VoiceStarted { id: string; inputRate: number; outputRate: number }

/// What a voice session sends the window, as `VoiceUpdate` names it in Rust.
export type VoiceUpdate =
  | { kind: "ready" }
  | { kind: "user_speech_started" }
  | { kind: "user_text"; text: string; done: boolean }
  | { kind: "agent_audio"; pcmBase64: string }
  | { kind: "agent_text"; text: string; done: boolean }
  | { kind: "tool_call"; callId: string; name: string; arguments: unknown }
  | { kind: "turn_done" }
  | { kind: "missing_key"; provider: VoiceProvider }
  | { kind: "error"; message: string }
  | { kind: "closed" };

const MAX_LINES = 2;
export const MAX_CHATS = 5;
export const MAX_REPLY_CHARS = 2000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const PROVIDERS: readonly VoiceProvider[] = ["openai", "gemini", "elevenlabs"];
const providerOf = (value: unknown): VoiceProvider | null => PROVIDERS.find(p => p === value) ?? null;

/// An update from the channel, or null when it is not one.
export function parseVoiceUpdate(raw: unknown): VoiceUpdate | null {
  if (!isRecord(raw)) return null;
  const { kind } = raw;

  switch (kind) {
    case "ready":
    case "user_speech_started":
    case "turn_done":
    case "closed":
      return { kind };
    case "user_text":
    case "agent_text":
      return typeof raw.text === "string" && typeof raw.done === "boolean" ? { kind, text: raw.text, done: raw.done } : null;
    case "agent_audio":
      return typeof raw.pcmBase64 === "string" ? { kind, pcmBase64: raw.pcmBase64 } : null;
    case "tool_call":
      return typeof raw.callId === "string" && typeof raw.name === "string" ? { kind, callId: raw.callId, name: raw.name, arguments: raw.arguments } : null;
    case "missing_key": {
      const provider = providerOf(raw.provider);
      return provider ? { kind, provider } : null;
    }
    case "error":
      return typeof raw.message === "string" ? { kind, message: raw.message } : null;
    default:
      return null;
  }
}

/// The answer of `voice_start`, or null when it is not one.
export function parseVoiceStarted(raw: unknown): VoiceStarted | null {
  if (!isRecord(raw)) return null;
  const { id, inputRate, outputRate } = raw;
  return typeof id === "string" && typeof inputRate === "number" && typeof outputRate === "number" ? { id, inputRate, outputRate } : null;
}

/// An agent transcript without the expressive tags a voice model speaks in, such as "[happy]" or "[laughs]".
export function hideStyleTags(text: string): string {
  return text.replace(/(^|[\s.,;:!?])((?:\[[A-Za-z][A-Za-z ,'-]{1,30}\](?!\()\s*)+)/g, (_all, lead: string, tags: string) => (/\S/.test(lead) && /\s$/.test(tags) ? `${lead} ` : lead));
}

function withText(lines: readonly VoiceLine[], role: VoiceLine["role"], text: string, done: boolean): VoiceLine[] {
  const last = lines[lines.length - 1];
  const shown = (value: string) => (role === "agent" ? hideStyleTags(value) : value);

  // A transcript grows by deltas and ends with the whole text. It may end after the other
  // side's line began, so it joins the last open line of its own role.
  const at = lines.findLastIndex(line => line.role === role && !line.done);
  const open = at >= 0 ? lines[at] : undefined;
  if (open) {
    const joined = done ? text : open.text + text;
    return lines.map((line, i) => (i === at ? { id: open.id, role, text: shown(joined), done } : line)).slice(-MAX_LINES);
  }

  return [...lines, { id: last ? last.id + 1 : 0, role, text: shown(text), done }].slice(-MAX_LINES);
}

/// The view after `update`.
export function voiceReduce(view: VoiceView, update: VoiceUpdate): VoiceView {
  switch (update.kind) {
    case "ready":
      return { ...view, phase: { kind: "listening" } };
    case "user_speech_started":
      return view.phase.kind === "speaking" ? { ...view, phase: { kind: "listening" } } : view;
    case "user_text":
      return { ...view, lines: withText(view.lines, "user", update.text, update.done) };
    case "agent_audio":
      return { ...view, phase: { kind: "speaking" } };
    case "agent_text":
      return { ...view, lines: withText(view.lines, "agent", update.text, update.done) };
    case "tool_call":
      if (update.name === "cancel_assistant") return view;
      return { ...view, phase: { kind: "thinking", tool: update.name === "ask_assistant" || update.name === "answer_assistant" ? null : update.name } };
    case "turn_done":
      return view.phase.kind === "speaking" ? { ...view, phase: { kind: "listening" } } : view;
    case "missing_key":
      return { ...view, phase: { kind: "missing_key", provider: update.provider } };
    case "error":
      return { ...view, phase: { kind: "error", message: update.message } };
    case "closed":
      return view.phase.kind === "error" || view.phase.kind === "missing_key" ? view : { ...view, phase: { kind: "idle" } };
  }
}

/// Whether `update` starts a new exchange, so the previous response no longer counts as done.
/// A user transcript that completes while the voice is speaking belongs to the reply in progress.
export function resetsResponse(phase: VoicePhase, update: VoiceUpdate): boolean {
  switch (update.kind) {
    case "user_speech_started":
    case "tool_call":
      return true;
    case "user_text":
      return phase.kind !== "speaking";
    default:
      return false;
  }
}

/// The assistant's current tool shown while it works, else the phase it had.
export function withTool(view: VoiceView, tool: string | null): VoiceView {
  return view.phase.kind === "thinking" && view.phase.tool !== tool ? { ...view, phase: { kind: "thinking", tool } } : view;
}

/// The phase after a tool call has its answer: speech follows, else it listens.
export function afterTool(view: VoiceView): VoiceView {
  return view.phase.kind === "thinking" ? { ...view, phase: { kind: "listening" } } : view;
}

/// `key` first, the others after it in their order, at most five.
export function rememberVoiceChat(list: readonly SessionKey[], key: SessionKey): SessionKey[] {
  const same = (a: SessionKey, b: SessionKey) => a.machine_id === b.machine_id && a.agent === b.agent && a.session === b.session;
  return [key, ...list.filter(other => !same(other, key))].slice(0, MAX_CHATS);
}

/// The chat a start became, when `started` (an `agent-started` payload) is for the start `key` holds.
export function namedChat(key: SessionKey, started: { start: string; session: Pick<SessionKey, "machine_id" | "agent"> & { id: string } }): SessionKey | null {
  if (key.session !== started.start) return null;
  return { machine_id: started.session.machine_id, agent: started.session.agent, session: started.session.id };
}

/// The remembered chats as stored, dropping what is not one and any start the machine never named.
export function parseVoiceChats(raw: string | null): SessionKey[] {
  if (!raw) return [];
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(value)) return [];
  const chats: SessionKey[] = [];

  for (const item of value) {
    if (isRecord(item) && typeof item.machine_id === "string" && typeof item.agent === "string" && typeof item.session === "string" && !isStarting(item.session)) {
      chats.push({ machine_id: item.machine_id, agent: item.agent, session: item.session });
    }
  }

  return chats.slice(0, MAX_CHATS);
}

/// What the assistant's chat is doing, for a tool call waiting on it.
export type AssistantProgress =
  | { kind: "working"; tool: string | null }
  | { kind: "question"; text: string }
  | { kind: "done"; reply: string };

const ACTIVE = new Set<string | undefined>(["asking", "working", "running", "starting"]);

/// Reads the assistant's page for a request sent when it held `baseline` entries
/// (`earlier + entries.length`). `sawActive` is whether the chat has been seen at work since,
/// and `staleQuestion` the id of the question that was open at the send. A question or an error
/// counts only once the request shows in the page (its user entry past the baseline, or the chat
/// at work), so what the page held before it cannot answer it. Null until then.
export function assistantProgress(page: AgentPage, baseline: number, sawActive: boolean, staleQuestion: number | null = null): AssistantProgress | null {
  const { session } = page;
  const total = page.earlier + page.entries.length;
  const fresh = page.entries.slice(Math.max(0, baseline - page.earlier));
  const lastUser = fresh.findLastIndex(entry => entry.kind === "user");
  const seen = lastUser >= 0 || sawActive;

  if (session.question) {
    const fresher = staleQuestion !== null && session.question.id !== staleQuestion;
    return session.question.id !== staleQuestion && (seen || fresher) ? { kind: "question", text: session.question.text } : null;
  }

  if (ACTIVE.has(session.status)) {
    const tool = fresh.findLast(entry => entry.kind === "tool")?.tool?.name ?? session.doing ?? null;
    return { kind: "working", tool };
  }

  const reply = replyAfter(lastUser < 0 ? fresh : fresh.slice(lastUser + 1));
  if (reply) return { kind: "done", reply };
  if (page.error && seen) return { kind: "done", reply: page.error };
  if (session.status === "ended" || (sawActive && total > baseline)) return { kind: "done", reply: "" };

  return null;
}

/// The assistant's closing words: the agent entries after its last tool or thought.
function replyAfter(entries: readonly { kind: string; text: string }[]): string {
  const last = entries.findLastIndex(entry => entry.kind !== "agent");
  const words = entries.slice(last + 1).filter(entry => entry.kind === "agent").map(entry => entry.text.trim()).filter(Boolean);
  return words.join("\n");
}

/// The words the model hears for a finished request.
export function replyText(progress: AssistantProgress): string {
  if (progress.kind === "question") return `Question from the assistant: ${progress.text.trim()}`;
  if (progress.kind === "done") return progress.reply.trim().slice(0, MAX_REPLY_CHARS) || "The assistant finished without a reply.";
  return STILL_WORKING;
}

export const STILL_WORKING = "The assistant is still working. Ask again for the result.";
export const CANCELLED = "Cancelled.";

/// The request or answer text of a tool call's arguments, or null when it has none.
export function toolText(args: unknown, field: "request" | "answer"): string | null {
  if (!isRecord(args)) return null;
  const value = args[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/// Parses a `VoiceTarget` sent over Tauri, or null when absent or invalid.
export function parseVoiceTarget(raw: unknown): VoiceTarget | null {
  if (!isRecord(raw)) return null;
  const { machine_id, agent, session, title, machine_name } = raw;
  if (typeof machine_id !== "string" || typeof agent !== "string" || typeof session !== "string") return null;
  if (!machine_id || !agent || !session) return null;
  return {
    machine_id,
    agent,
    session,
    title: typeof title === "string" && title.trim() ? title.trim() : null,
    machine_name: typeof machine_name === "string" && machine_name.trim() ? machine_name.trim() : null,
  };
}

/// Whether two session keys refer to the same chat.
export function sameSessionKey(a: SessionKey | null, b: SessionKey | null): boolean {
  return Boolean(a && b && a.machine_id === b.machine_id && a.agent === b.agent && a.session === b.session);
}

/// Compact label for the bound chat shown on the voice card.
export function voiceTargetLabel(target: VoiceTarget): string {
  const name = target.title || target.agent;
  return target.machine_name ? `${name} · ${target.machine_name}` : name;
}

/// Whether `n` is the number of one of the five recent chats, as a switch asks for it.
export function isVoiceChat(n: unknown): n is 1 | 2 | 3 | 4 | 5 {
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5;
}
