// The window's voice session: connects the microphone and speaker to the app's voice
// commands, and runs the model's three assistant tools against a Beep assistant chat.
import { Channel, invoke, logError } from "../../ui/tauri.ts";
import { reason } from "../../ui/format.ts";
import { openMic, pcmChunks, type Mic } from "../../stores/chat/mic.ts";
import { Playback } from "../../stores/voice/playback.ts";
import { loadAssistant } from "../../stores/settings/assistant.ts";
import { AGENT_ACTIVE, ensureAgentHosts, type AgentPage, type OpenAgent } from "../../stores/agents/agents-state.ts";
import { openOf, where } from "../../stores/agents/conversation-state.ts";
import { transcriptKey, transcripts } from "../../stores/agents/transcript-cache-state.ts";
import { startAssistant } from "../session/agentnew.tsx";
import { feed } from "../session/session-follow.ts";
import { replyToQuestion, sendOnce } from "../session/messages.ts";
import {
  afterTool, assistantProgress, CANCELLED, parseVoiceChats, parseVoiceStarted, parseVoiceUpdate, rememberVoiceChat, replyText, STILL_WORKING, toolText, voiceReduce, VOICE_IDLE, withTool,
  type AssistantProgress, type SessionKey, type VoiceUpdate, type VoiceView,
} from "../../stores/voice/voice-state.ts";

const CHATS_KEY = "beep.voice.chats";
/// How long a tool call waits for the assistant before the model is told to ask again.
const TOOL_DEADLINE_MS = 120_000;

/// One open voice session, from `voice_start` to its close.
interface Run {
  id: string | null;
  mic: Mic | null;
  playback: Playback | null;
  /// Audio chunks go out one after another.
  sending: Promise<unknown>;
  closed: boolean;
  /// Ends the tool call waiting on the assistant, with what the model hears.
  abort: ((reply: string) => void) | null;
}

let view: VoiceView = { ...VOICE_IDLE };
let run: Run | null = null;
let chats: SessionKey[] = parseVoiceChats(localStorage.getItem(CHATS_KEY));
const listeners = new Set<() => void>();

function show(next: VoiceView) {
  view = next;
  for (const listener of [...listeners]) listener();
}

const apply = (update: VoiceUpdate) => show(voiceReduce(view, update));

function fail(r: Run, message: string) {
  if (r.closed) return;
  show(voiceReduce(view, { kind: "error", message }));
  finish(r);
}

/// Releases the run's devices and the app's session. The view keeps its phase.
function finish(r: Run) {
  if (r.closed) return;
  r.closed = true;
  if (run === r) run = null;
  r.abort?.(CANCELLED);
  const { id, mic, playback } = r;
  playback?.close();
  void r.sending.then(() => mic?.close()).catch(() => {});
  if (id) void invoke("voice_stop", { id }).catch((error: unknown) => logError(`voice stop: ${String(error)}`));
}

function sendPcm(r: Run, pcm: Int16Array) {
  const id = r.id;
  if (!id || r.closed || view.muted) return;

  for (const pcmBase64 of pcmChunks(pcm)) {
    r.sending = r.sending.then(() => invoke("voice_audio", { id, pcmBase64 })).catch((error: unknown) => logError(`voice audio: ${String(error)}`));
  }
}

async function open() {
  if (run) return;
  const r: Run = { id: null, mic: null, playback: null, sending: Promise.resolve(), closed: false, abort: null };
  run = r;
  show({ ...VOICE_IDLE, phase: { kind: "connecting" }, session: view.session, muted: view.muted });

  const onEvent = new Channel<unknown>();
  onEvent.onmessage = raw => {
    const update = parseVoiceUpdate(raw);
    if (update && !r.closed) handle(r, update);
  };

  try {
    const started = parseVoiceStarted(await invoke<unknown>("voice_start", { onEvent }));
    if (!started) throw new Error("The app sent no voice session.");
    r.id = started.id;

    if (r.closed) {
      void invoke("voice_stop", { id: started.id }).catch(() => {});
      return;
    }

    r.playback = new Playback(started.outputRate, () => { if (!r.closed && view.phase.kind === "speaking") apply({ kind: "turn_done" }); });
    r.mic = await openMic(started.inputRate, pcm => sendPcm(r, pcm), () => fail(r, "Microphone disconnected."));
    if (r.closed) void r.mic.close();
  } catch (error: unknown) {
    // A missing key already told the view, which shows how to fix it.
    if (view.phase.kind === "missing_key") finish(r);
    else fail(r, reason(error));
  }
}

function close() {
  const r = run;
  if (r) finish(r);
  show({ ...VOICE_IDLE, session: view.session, muted: view.muted });
}

function handle(r: Run, update: VoiceUpdate) {
  switch (update.kind) {
    case "agent_audio":
      r.playback?.push(update.pcmBase64);
      apply(update);
      return;
    case "user_speech_started": {
      const playback = r.playback;
      // Only audio still queued was cut off; there is nothing to truncate otherwise.
      if (playback?.busy && r.id) {
        const id = r.id;
        void invoke("voice_interrupted", { id, playedMs: Math.round(playback.clear()) }).catch((error: unknown) => logError(`voice interrupted: ${String(error)}`));
      }
      apply(update);
      return;
    }
    case "turn_done":
      r.playback?.turnDone();
      // Speech still queued plays on; the playback says when it ends.
      if (!r.playback?.busy) apply(update);
      return;
    case "tool_call":
      apply(update);
      void runTool(r, update.callId, update.name, update.arguments);
      return;
    case "closed":
      apply(update);
      finish(r);
      return;
    default:
      apply(update);
  }
}

function remember(key: SessionKey) {
  chats = rememberVoiceChat(chats, key);
  localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
  show({ ...view, session: key });
}

function pickChat(n: 1 | 2 | 3 | 4 | 5) {
  const key = chats[n - 1];
  if (key) show({ ...view, session: key });
}

function newChat() {
  show({ ...view, session: null });
}

function toggleMute() {
  show({ ...view, muted: !view.muted });
}

/// Runs one tool call and gives the model its answer.
async function runTool(r: Run, callId: string, name: string, args: unknown) {
  let output: string;

  try {
    output = await tool(r, name, args);
  } catch (error: unknown) {
    output = `The assistant failed: ${reason(error)}`;
  }

  const id = r.id;
  if (r.closed || !id) return;
  show(afterTool(view));
  await invoke("voice_tool_result", { id, callId, output }).catch((error: unknown) => logError(`voice tool result: ${String(error)}`));
}

async function tool(r: Run, name: string, args: unknown): Promise<string> {
  switch (name) {
    case "ask_assistant": {
      const request = toolText(args, "request");
      return request ? ask(r, request, false) : "No request was given.";
    }
    case "answer_assistant": {
      const answer = toolText(args, "answer");
      return answer ? ask(r, answer, true) : "No answer was given.";
    }
    case "cancel_assistant":
      return cancel(r);
    default:
      return `Unknown tool ${name}.`;
  }
}

async function cancel(r: Run): Promise<string> {
  const key = view.session;
  if (!key) return "There is nothing to cancel.";
  r.abort?.(CANCELLED);
  const failed = await sendOnce(key, { cancel: null }, null);
  return failed ? `Could not cancel: ${failed.message}` : CANCELLED;
}

/// Sends `text` to the voice chat, starting one when there is none, and waits for its turn to end.
async function ask(r: Run, text: string, answer: boolean): Promise<string> {
  const wait = new Wait(r);

  try {
    const key = view.session;
    const page = key ? await wait.page(key) : null;
    if (key && !page) return STILL_WORKING;

    // A chat that ended is left for a new one.
    if (key && page && page.session.status !== "ended") return await wait.send(key, page, text, answer);
    return await wait.start(text);
  } finally {
    wait.release();
  }
}

/// A tool call waiting on the assistant: follows its chat through the transcript cache until
/// the turn it sent ends, a question comes, the call is cancelled or the deadline passes.
class Wait {
  private readonly run: Run;
  private release_ = () => {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private done: ((reply: string) => void) | null = null;
  private readonly expired: Promise<string>;

  constructor(r: Run) {
    this.run = r;
    // One deadline covers the whole call: the first page, the send and the turn.
    this.expired = new Promise<string>(resolve => {
      this.done = resolve;
      this.timer = setTimeout(() => resolve(STILL_WORKING), TOOL_DEADLINE_MS);
    });
    r.abort?.(CANCELLED);
    r.abort = reply => this.done?.(reply);
  }

  release() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.release_();
    this.release_ = () => {};
    if (this.run.abort) this.run.abort = null;
  }

  private follow(key: OpenAgent) {
    this.release_();
    const name = transcriptKey(key);
    // A follow that cannot open is read once instead.
    const read = () => void invoke<AgentPage>("agent_view", where(key)).then(page => {
      if (!transcripts.peek(name)) transcripts.receive(name, { kind: "snapshot", page, cursor: { start: page.earlier, next: page.earlier + page.entries.length, fingerprint: "" }, resumed: false });
    }).catch((error: unknown) => logError(`voice chat read: ${String(error)}`));
    this.release_ = feed.hold(key, read);
    return name;
  }

  /// The chat's first page, or null at the deadline.
  async page(key: OpenAgent): Promise<AgentPage | null> {
    const name = this.follow(key);
    const got = await this.until(() => transcripts.peek(name)?.page ?? null);
    return typeof got === "string" ? null : got;
  }

  /// Sends to the existing chat and waits for the turn.
  async send(key: OpenAgent, page: AgentPage, text: string, answer: boolean): Promise<string> {
    const baseline = page.earlier + page.entries.length;
    const question = page.session.question;
    let failed: { message: string } | null;

    if (answer && question) failed = await replyToQuestion(key, question.id, text).then(result => (result ? { message: reason(result.error) } : null));
    else if (AGENT_ACTIVE.has(page.session.status)) failed = await sendOnce(key, { steer: { text } }, null);
    else failed = await sendOnce(key, { prompt: { text } }, null);

    return failed ? `Could not reach the assistant: ${failed.message}` : this.turn(key, baseline);
  }

  /// Starts a chat with `text` as its first message and waits for its turn.
  async start(text: string): Promise<string> {
    const [pick, hosts] = await Promise.all([loadAssistant(), ensureAgentHosts()]);
    const started = await startAssistant(text, pick, hosts, null);
    const key = openOf(started.session);
    remember(key);
    return this.turn(key, 0);
  }

  private async turn(key: OpenAgent, baseline: number): Promise<string> {
    const name = this.follow(key);
    let sawActive = false;

    const got = await this.until(() => {
      const page = transcripts.peek(name)?.page;
      if (!page) return null;
      const progress = assistantProgress(page, baseline, sawActive);
      if (progress?.kind === "working") {
        sawActive = true;
        show(withTool(view, progress.tool));
        return null;
      }

      return progress;
    });

    return typeof got === "string" ? got : replyText(got);
  }

  /// The first non-null `check` result as the cache changes, or the words the call ended with.
  private until<T extends AgentPage | AssistantProgress>(check: () => T | null): Promise<T | string> {
    return new Promise<T | string>(resolve => {
      let off = () => {};
      const settle = (value: T | string) => { off(); resolve(value); };
      const look = () => { const found = check(); if (found) settle(found); };
      off = transcripts.subscribe(look);
      void this.expired.then(settle);
      look();
    });
  }
}

export const voice = {
  view: () => view,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  open,
  close,
  pickChat,
  newChat,
  toggleMute,
};
