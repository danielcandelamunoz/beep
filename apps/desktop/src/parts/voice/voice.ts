// The window's voice session: connects the microphone and speaker to the app's voice
// commands, and runs the model's three assistant tools against a Beep assistant chat.
import { Channel, invoke, listen, logError } from "../../ui/tauri.ts";
import { reason } from "../../ui/format.ts";
import { openMic, pcmChunks, type Mic } from "../../stores/chat/mic.ts";
import { Playback } from "../../stores/voice/playback.ts";
import { loadAssistant } from "../../stores/settings/assistant.ts";
import { AGENT_ACTIVE, ensureAgentHosts, type AgentPage, type OpenAgent } from "../../stores/agents/agents-state.ts";
import { openOf, where } from "../../stores/agents/conversation-state.ts";
import { transcriptKey, transcripts, type TranscriptUpdate } from "../../stores/agents/transcript-cache-state.ts";
import { became, isStarting, type AgentStarted } from "../../stores/agents/starting-state.ts";
import { beginAssistant } from "../../stores/agents/assistant-start.ts";
import { AgentFeed } from "../../stores/agents/agentfeed-state.ts";
import { nativeFeed } from "../../stores/agents/agentfeed-native.ts";
import { viewRead } from "../../stores/agents/older-state.ts";
import { replyToQuestion, sendOnce } from "../../stores/agents/agentsend.ts";
import {
  afterTool, assistantProgress, CANCELLED, namedChat, parseVoiceChats, parseVoiceStarted, parseVoiceUpdate, rememberVoiceChat, replyText, resetsResponse, sameSessionKey, STILL_WORKING, toolText, voiceReduce, VOICE_IDLE, withTool,
  type AssistantProgress, type SessionKey, type VoiceTarget, type VoiceUpdate, type VoiceView,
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
  /// The assistant turn a tool call sent and has not seen end, kept after a call timed out.
  turn: Turn | null;
  /// The first ask's setup (reading the chat or starting one, then sending), which later asks wait for.
  setup: Promise<Turn> | null;
  /// Counts chat switches, so a setup that began before one can tell.
  chats: number;
  /// A turn that ended while no call waited on it: the next ask returns it first.
  late: { progress: AssistantProgress; request: string } | null;
  /// The tool calls waiting on the assistant; each ends the call with what the model hears.
  waiters: Set<(reply: string) => void>;
  /// The model's current response is complete, so queued speech ending ends "speaking".
  responseDone: boolean;
}

/// One watched assistant turn: its outcome, shared by every call waiting on it.
interface Turn {
  key: OpenAgent;
  /// The text that started it, so a later ask for something else is not given its result.
  request: string;
  outcome: Promise<AssistantProgress>;
  stop(): void;
}

let view: VoiceView = { ...VOICE_IDLE };
let run: Run | null = null;
let chats: SessionKey[] = parseVoiceChats(localStorage.getItem(CHATS_KEY));
const listeners = new Set<() => void>();

/// The voice window is short, so reads ask for as many entries as a center window would,
/// keeping a turn's tail whole.
const VOICE_LAST = viewRead(900);

/// Follows the chats a call watches.
const feed = new AgentFeed<OpenAgent, TranscriptUpdate<AgentPage>>({
  ...nativeFeed,
  open: (o, id, receive) => nativeFeed.openWith(o, id, receive, VOICE_LAST),
  unfollowed() {},
  receive: (o, update) => { if (!transcripts.receive(transcriptKey(o), update)) feed.drop(o); },
  disconnected() {},
  failed() {},
});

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
  dropTurn(r);
  for (const end of [...r.waiters]) end(ENDED);
  const { id, mic, playback } = r;
  playback?.close();
  void r.sending.then(() => mic?.close()).catch(() => {});
  if (id) void invoke("voice_stop", { id }).catch((error: unknown) => logError(`voice stop: ${String(error)}`));
}

function sendPcm(r: Run, pcm: Int16Array) {
  const id = r.id;
  if (!id || r.closed) return;

  // Muted audio is silence, so the model's turn detection still hears the user stop.
  for (const pcmBase64 of pcmChunks(view.muted ? new Int16Array(pcm.length) : pcm)) {
    r.sending = r.sending.then(() => invoke("voice_audio", { id, pcmBase64 })).catch((error: unknown) => logError(`voice audio: ${String(error)}`));
  }
}

async function open() {
  if (run) return;
  const r: Run = { id: null, mic: null, playback: null, sending: Promise.resolve(), closed: false, turn: null, setup: null, chats: 0, late: null, waiters: new Set(), responseDone: false };
  run = r;
  show({ ...VOICE_IDLE, phase: { kind: "connecting" }, session: view.session, target: view.target, muted: view.muted });

  const onEvent = new Channel<unknown>();
  onEvent.onmessage = raw => {
    const update = parseVoiceUpdate(raw);
    if (!update) return;
    // The start's rejection can land first and close the run; the key's fix still shows.
    if (r.closed) {
      if (update.kind === "missing_key" && view.phase.kind === "error") apply(update);
      return;
    }
    handle(r, update);
  };

  try {
    const startArgs = view.target ? { onEvent, target: view.target } : { onEvent };
    const started = parseVoiceStarted(await invoke<unknown>("voice_start", startArgs));
    if (!started) throw new Error("The app sent no voice session.");
    r.id = started.id;

    if (r.closed) {
      void invoke("voice_stop", { id: started.id }).catch(() => {});
      return;
    }

    r.playback = new Playback(started.outputRate, () => settleSpeaking(r));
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
  show({ ...VOICE_IDLE, session: view.session, target: view.target, muted: view.muted });
  void invoke("voice_orb_close");
}

function handle(r: Run, update: VoiceUpdate) {
  if (resetsResponse(view.phase, update)) r.responseDone = false;

  switch (update.kind) {
    case "agent_audio":
      r.playback?.push(update.pcmBase64);
      apply(update);
      return;
    case "agent_text":
      apply(update);
      if (update.done) {
        r.responseDone = true;
        settleSpeaking(r);
      }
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
      r.responseDone = true;
      settleSpeaking(r);
      return;
    case "tool_call":
      apply(update);
      void runTool(r, update.callId, update.name, update.arguments);
      return;
    case "closed":
      apply(update);
      finish(r);
      // A clean close would leave an empty card with live buttons.
      if (view.phase.kind === "idle") void invoke("voice_orb_close");
      return;
    default:
      apply(update);
  }
}

/// Speaking ends when the response is complete and its queued speech has played out, so gaps
/// between streamed chunks do not flip the phase.
function settleSpeaking(r: Run) {
  if (r.closed || !r.responseDone || r.playback?.busy || view.phase.kind !== "speaking") return;
  apply({ kind: "turn_done" });
}

function listChat(key: SessionKey) {
  chats = rememberVoiceChat(chats, key);
  localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
}

function pickChat(n: 1 | 2 | 3 | 4 | 5) {
  const key = chats[n - 1];
  if (!key) return;
  const wasBound = view.target !== null;
  if (run) leaveChat(run);
  show({ ...view, session: key, target: null });
  if (wasBound) {
    void invoke("voice_orb_set_target", { target: null }).catch(() => {});
    reconnect();
  }
}

function setTarget(target: VoiceTarget | null, shouldReconnect = false) {
  const same = sameSessionKey(view.target, target) && view.target?.title === target?.title && view.target?.machine_name === target?.machine_name;
  if (same) return;
  if (run) leaveChat(run);
  const session = target ? { machine_id: target.machine_id, agent: target.agent, session: target.session } : null;
  show({ ...view, session, target });
  if (shouldReconnect) reconnect();
}

function newChat() {
  const wasBound = view.target !== null;
  if (run) leaveChat(run);
  show({ ...view, session: null, target: null });
  if (wasBound) {
    void invoke("voice_orb_set_target", { target: null }).catch(() => {});
    reconnect();
  }
}

/// Restarts the live voice provider session so it picks up the new target's prompt.
function reconnect() {
  const current = run;
  if (current) finish(current);
  void open();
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
      return invoke<string>("voice_tool_run", { name, arguments: args ?? {} });
  }
}

async function cancel(r: Run): Promise<string> {
  const key = view.session;
  if (!key) return "There is nothing to cancel.";
  dropTurn(r);
  for (const end of [...r.waiters]) end(CANCELLED);
  const failed = await sendOnce(key, { cancel: null }, null);
  return failed ? `Could not cancel: ${failed.message}` : CANCELLED;
}

/// Ends the calls waiting on the old chat at once.
function leaveChat(r: Run) {
  r.chats++;
  dropTurn(r);
  for (const end of [...r.waiters]) end(SWITCHED);
}

/// Stops watching the run's turn and forgets a result nobody took.
function dropTurn(r: Run) {
  r.turn?.stop();
  r.turn = null;
  r.late = null;
}

/// Watches `key` through the transcript cache for the end of the turn sent when it held
/// `baseline` entries. The outcome is shared by every call that waits on it.
/// A watched start moves to the session it becomes, read again from its first entry.
function watch(r: Run, key: OpenAgent, request: string, baseline: number, staleQuestion: number | null): Turn {
  let name = transcriptKey(key);
  let stopped = false;
  let unlisten = () => {};
  let unchanged = () => {};
  let settle: (progress: AssistantProgress) => void = () => {};
  const outcome = new Promise<AssistantProgress>(resolve => { settle = resolve; });
  let sawActive = false;
  let off = () => {};

  // A follow that cannot open is read once instead.
  // The key and its cache name are taken at the call: a reply that lands after the rename stays with the start.
  const load = (fresh: boolean) => { const at = name; void readPage(turn.key).then(page => {
    if (at !== name) return;
    if (fresh || !transcripts.peek(at)) transcripts.receive(at, { kind: "snapshot", page, cursor: { start: page.earlier, next: page.earlier + page.entries.length, fingerprint: "" }, resumed: false });
  }).catch((error: unknown) => logError(`voice chat read: ${String(error)}`)); };
  const read = () => load(false);
  let unhold = feed.hold(key, read);
  const stop = () => { stopped = true; off(); unhold(); unlisten(); unchanged(); };
  const turn: Turn = { key, request, outcome, stop };

  const look = () => {
    const page = transcripts.peek(name)?.page;
    if (!page) return;
    const progress = assistantProgress(page, baseline, sawActive, staleQuestion);
    if (!progress) return;

    if (progress.kind === "working") {
      sawActive = true;
      const next = withTool(view, progress.tool);
      if (next !== view) show(next);
      return;
    }

    stop();
    if (r.turn === turn) r.turn = null;
    // Nobody waits: the next ask gets it first.
    if (r.waiters.size === 0) r.late = { progress, request };
    settle(progress);
  };

  const follow = (named: OpenAgent) => {
    if (stopped || turn.key !== key) return;
    unchanged();
    unhold();
    turn.key = named;
    name = transcriptKey(named);
    baseline = 0;
    sawActive = false;
    unhold = feed.hold(named, read);
    listChat(named);
    if (view.session?.session === key.session) show({ ...view, session: named });
    look();
  };

  if (isStarting(key.session)) {
    // A start's follow never opens and its failure is only announced, so it is read again then.
    let gone = false;
    unchanged = () => { gone = true; };
    void listen<string>("sessions-changed", ({ payload }) => {
      if (!gone && payload === key.session) load(true);
    }).then(un => {
      if (gone) { un(); return; }
      unchanged = () => { gone = true; un(); };
    }, (error: unknown) => logError(`voice start refresh: ${String(error)}`));

    void listen<AgentStarted>("agent-started", ({ payload }) => {
      const named = namedChat(key, payload);
      if (named) follow(named);
    }).then(un => {
      if (stopped) { un(); return; }
      unlisten = un;
      // The event may have come before the listener was in place.
      const row = became.get(key.session);
      if (row) follow(openOf(row));
    }, (error: unknown) => logError(`voice start follow: ${String(error)}`));
  }

  off = transcripts.subscribe(look);
  // Held before the first look, which may settle the turn at once.
  r.turn = turn;
  look();

  return turn;
}

/// Sends `text` to the voice chat, starting one when there is none, and waits for its turn to end.
async function ask(r: Run, text: string, answer: boolean): Promise<string> {
  // One deadline per call; the turn it waits on goes on after it.
  let end: (reply: string) => void = () => {};
  const ended = new Promise<string>(resolve => { end = resolve; });
  const timer = setTimeout(() => end(STILL_WORKING), TOOL_DEADLINE_MS);
  r.waiters.add(end);

  const job = serve(r, text, answer).then(progress => replyText(progress), (error: unknown) => `The assistant failed: ${reason(error)}`);

  try {
    return await Promise.race([ended, job]);
  } finally {
    clearTimeout(timer);
    r.waiters.delete(end);
  }
}

/// The outcome of this ask: the turn that ran past an earlier deadline, the one a pending call
/// waits on (steered), or a new one.
async function serve(r: Run, text: string, answer: boolean): Promise<AssistantProgress> {
  // A first ask still setting up decides the chat; this one joins its turn.
  const epoch = r.chats;
  while (r.setup) await r.setup.catch(() => {});
  // The user switched chats while this call waited: its words were for the old one.
  if (r.chats !== epoch) throw new Error(SWITCHED);

  // A result left from a timed-out call answers only the same request.
  const late = r.late;
  r.late = null;
  if (late && late.request === text) return late.progress;

  const running = r.turn;
  if (running) {
    // Timed out earlier: wait on it again. Another call waiting on it, or a different request: steer it, share its end.
    if (r.waiters.size > 1 || running.request !== text) await deliver(running.key, text, answer);
    return running.outcome;
  }

  const setup = begin(r, text, answer);
  r.setup = setup;
  const done = () => { if (r.setup === setup) r.setup = null; };
  setup.then(done, done);

  return (await setup).outcome;
}

/// Sends the first message of a turn, to the voice chat or a new one, and watches the turn.
async function begin(r: Run, text: string, answer: boolean): Promise<Turn> {
  const epoch = r.chats;
  const key = view.session;
  const page = key ? await readPage(key) : null;
  if (r.chats !== epoch) throw new Error(SWITCHED);

  if (key && page && page.session.status !== "ended") {
    const turn = watch(r, key, text, page.earlier + page.entries.length, page.session.question?.id ?? null);

    try {
      await deliver(key, text, answer, page);
    } catch (error: unknown) {
      turn.stop();
      if (r.turn === turn) r.turn = null;
      throw error;
    }

    return turn;
  }

  const [pick, hosts] = await Promise.all([loadAssistant(), ensureAgentHosts()]);
  if (r.chats !== epoch) throw new Error(SWITCHED);

  const started = await beginAssistant(text, pick, hosts, null);
  // A start is watched as it is, so a failed one still ends the turn; watch follows it once named.
  const chat = openOf(started.session);
  if (!isStarting(chat.session)) listChat(chat);

  // The user moved on: the chat stays listed but is not the current one.
  if (r.chats !== epoch) throw new Error(SWITCHED);
  show({ ...view, session: chat });

  return watch(r, chat, text, 0, null);
}

const readPage = (key: OpenAgent) => invoke<AgentPage>("agent_view", { ...where(key), last: VOICE_LAST });

/// Sends `text` to the chat: as the answer to its open question, a steer while its turn runs,
/// else a message.
async function deliver(key: OpenAgent, text: string, answer: boolean, known?: AgentPage): Promise<void> {
  const page = known ?? transcripts.peek(transcriptKey(key))?.page ?? null;
  const question = page?.session.question ?? null;
  let failed: { message: string } | null;

  if (answer && question) failed = await replyToQuestion(key, question.id, text).then(result => (result ? { message: reason(result.error) } : null));
  else if (page && AGENT_ACTIVE.has(page.session.status)) failed = await sendOnce(key, { steer: { text } }, null);
  else failed = await sendOnce(key, { prompt: { text } }, null);

  // Prompts and steers always hand off to the outbox (`waiting`); it delivers them asynchronously.
  if (failed && (!("kind" in failed) || (failed.kind !== "waiting" && failed.kind !== "timeout"))) {
    throw new Error(`Could not reach the assistant: ${failed.message}`);
  }
}

const SWITCHED = "Switched chats.";
const ENDED = "The voice session ended.";

export const voice = {
  view: () => view,
  /// The live meters of the microphone and the speaker, for the orb.
  levels: (): { mic: AnalyserNode | null; out: AnalyserNode | null } => ({ mic: run?.mic?.level ?? null, out: run?.playback?.level ?? null }),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  open,
  close,
  pickChat,
  setTarget,
  newChat,
  toggleMute,
};
