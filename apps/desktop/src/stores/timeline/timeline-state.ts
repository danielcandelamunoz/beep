// Pure data merging, lane assignment, vertical layout, and viewport windowing
// for the Session & Prompt Timeline (#781).

import { base, formatAgo, plural } from "../../ui/format.ts";

export type TurnFrom = "user" | "agent" | "node";

export type TurnStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled"
  | "failed"
  | "other";

export interface TimelineQuestion {
  /// Seconds after `turn.at` when the question was asked.
  asked: number;
  /// Seconds after `turn.at` when answered; null while still waiting.
  answered: number | null;
}

export interface TimelineSteer {
  /// Seconds after `turn.at` when the steer joined the running turn.
  at: number;
  text: string;
}

export interface TimelineTurn {
  machine_id: string;
  machine_name: string;
  session: string;
  agent: string;
  cwd: string;
  title: string | null;
  /// Unix seconds when the prompt was sent.
  at: number;
  from: TurnFrom;
  text: string;
  /// Unix seconds when the turn ended; null while running.
  ended_at: number | null;
  stop: TurnStopReason | null;
  /// Seconds after `at` when each tool call started.
  tools: number[];
  questions: TimelineQuestion[];
  steers: TimelineSteer[];
  reply: string;
}

export interface TimelineOutdatedMachine {
  machine_id: string;
  machine_name: string;
}

export interface TimelineProjectColor {
  name: string;
  color: string;
  folders: readonly { machine_id: string; folder: string }[];
}

export interface TimelineLayoutInput {
  turns: readonly TimelineTurn[];
  projects: readonly TimelineProjectColor[];
  selectedTurnKey: string | null;
  openSessionId: string | null;
  nowMs?: number;
}

export type MomentKind = "prompt" | "steer" | "end" | "now";
export type MomentTone = "default" | "muted" | "accent" | "err";

export interface TimelinePoint {
  key: string;
  turnKey: string;
  session: string;
  turn: TimelineTurn;
  kind: MomentKind;
  /// Milliseconds since epoch.
  atMs: number;
  x: number;
  y: number;
  color: string;
  faint: boolean;
  /// True when the prompt dot is filled (user prompt or steer); false for hollow dot.
  filled: boolean;
  /// Dot radius in px (0 when rendered by Spinner).
  radius: number;
  /// Main label text; empty on ordinary finished unselected end dots.
  label: string;
  /// Secondary mono subtitle (e.g. "12 tools · 3 min").
  detail: string;
  tone: MomentTone;
  /// True when this point is the session's newest moment and carries the mono session header above it.
  header: string | null;
  /// True when a running turn is waiting on a permission question.
  asking: boolean;
}

export interface TimelineNote {
  key: string;
  y: number;
  day: string | null;
  quiet: string | null;
}

export interface TimelineLine {
  key: string;
  session: string;
  x: number;
  top: number;
  bottom: number;
  color: string;
  working: boolean;
  faint: boolean;
}

export interface TimelineWaitSpan {
  key: string;
  session: string;
  x: number;
  top: number;
  bottom: number;
  faint: boolean;
}

export interface TimelineTick {
  key: string;
  session: string;
  x: number;
  y: number;
  color: string;
  faint: boolean;
}

export interface TimelineLayout {
  height: number;
  /// X coordinate where labels begin, to the right of all active lanes.
  textX: number;
  points: TimelinePoint[];
  /// Prompt points in top-to-bottom order for Up/Down keyboard navigation.
  promptKeys: string[];
  notes: TimelineNote[];
  lines: TimelineLine[];
  waits: TimelineWaitSpan[];
  ticks: TimelineTick[];
}

export interface TimelineSlice {
  points: TimelinePoint[];
  notes: TimelineNote[];
  lines: TimelineLine[];
  waits: TimelineWaitSpan[];
  ticks: TimelineTick[];
}

const GUTTER = 48;
const LANE = 14;
const MAX_LANES = 6;
const QUIET_MS = 45 * 60_000;
const MAX_GAP_PX = 32;
const MAX_HELD_TURNS = 2500;
const UNPROJECTED_COLOR = "var(--muted)";

/// Stable key identifying one turn across refreshes and cache restores.
export function turnKey(turn: Pick<TimelineTurn, "machine_id" | "session" | "at">): string {
  return `${turn.machine_id}\n${turn.session}\n${turn.at}`;
}

/// Merges `incoming` turns into `existing`, newest first, deduplicated by `(machine_id, session, at)`.
export function mergeTimelineTurns(
  existing: readonly TimelineTurn[],
  incoming: readonly TimelineTurn[],
): TimelineTurn[] {
  const byKey = new Map<string, TimelineTurn>();
  for (const turn of existing) byKey.set(turnKey(turn), turn);
  for (const turn of incoming) byKey.set(turnKey(turn), turn);

  const merged = [...byKey.values()].sort(
    (a, b) =>
      b.at - a.at
      || a.session.localeCompare(b.session)
      || a.machine_id.localeCompare(b.machine_id),
  );
  return merged.length > MAX_HELD_TURNS ? merged.slice(0, MAX_HELD_TURNS) : merged;
}

/// Returns the unix-second cursor to query `machineId` from on a live `agents` event:
/// the oldest running turn on that machine, else its newest turn, else `null`.
export function machineRefreshSince(turns: readonly TimelineTurn[], machineId: string): number | null {
  let oldestRunning: number | null = null;
  let newestAny: number | null = null;

  for (const turn of turns) {
    if (turn.machine_id !== machineId) continue;
    if (newestAny === null || turn.at > newestAny) newestAny = turn.at;
    if (turn.ended_at === null && (oldestRunning === null || turn.at < oldestRunning)) {
      oldestRunning = turn.at;
    }
  }

  return oldestRunning ?? newestAny;
}

/// Returns the oldest `at` timestamp held, for paging older turns via `before`.
export function oldestTurnAt(turns: readonly TimelineTurn[]): number | null {
  if (!turns.length) return null;
  let oldest = turns[0].at;
  for (const turn of turns) {
    if (turn.at < oldest) oldest = turn.at;
  }
  return oldest;
}

function normalizePath(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean || "/";
}

function pathInside(cwd: string, folder: string): boolean {
  const a = normalizePath(cwd);
  const b = normalizePath(folder);
  return a === b || a.startsWith(`${b}/`);
}

function projectColorFor(
  turn: Pick<TimelineTurn, "machine_id" | "cwd">,
  projects: readonly TimelineProjectColor[],
): string {
  if (!turn.cwd) return UNPROJECTED_COLOR;
  let bestLen = -1;
  let bestColor: string | null = null;

  for (const project of projects) {
    for (const loc of project.folders) {
      if (loc.machine_id === turn.machine_id && pathInside(turn.cwd, loc.folder)) {
        const len = normalizePath(loc.folder).length;
        if (len > bestLen) {
          bestLen = len;
          bestColor = project.color;
        }
      }
    }
  }
  if (bestColor) return bestColor;

  for (const project of projects) {
    for (const loc of project.folders) {
      if (pathInside(turn.cwd, loc.folder)) {
        const len = normalizePath(loc.folder).length;
        if (len > bestLen) {
          bestLen = len;
          bestColor = project.color;
        }
      }
    }
  }

  return bestColor ?? UNPROJECTED_COLOR;
}

export function formatTurnDuration(durationSec: number): string | null {
  if (!Number.isFinite(durationSec) || durationSec < 1) return null;
  const secs = Math.round(durationSec);
  if (secs < 60) return `${secs} s`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hours} h ${rem} m` : `${hours} h`;
}

function nonUserPromptLabel(from: TurnFrom): string {
  if (from === "node") return "Continued after restart";
  return "Subagent reported";
}

function stopLabel(stop: TurnStopReason | null): { text: string; tone: MomentTone } | null {
  switch (stop) {
    case "failed": return { text: "Failed", tone: "err" };
    case "refusal": return { text: "Refused", tone: "err" };
    case "cancelled": return { text: "Stopped", tone: "muted" };
    case "max_tokens": return { text: "Token limit", tone: "muted" };
    case "max_turn_requests": return { text: "Request limit", tone: "muted" };
    case "other": return { text: "Stopped", tone: "muted" };
    default: return null;
  }
}

export function dayHeading(ms: number, nowMs: number): string {
  const date = new Date(ms);
  const today = new Date(nowMs);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

interface RawMoment {
  key: string;
  turnKey: string;
  session: string;
  turn: TimelineTurn;
  kind: MomentKind;
  atMs: number;
  orderRank: number; // higher renders above when timestamps tie (end > steer > prompt)
  filled: boolean;
  radius: number;
  label: string;
  detail: string;
  tone: MomentTone;
  asking: boolean;
}

interface TurnSpanRef {
  turnKey: string;
  session: string;
  fromKey: string;
  toKey: string;
  startSec: number;
  endSec: number;
  tools: readonly number[];
  questions: readonly TimelineQuestion[];
}

function sessionHeaderText(turn: TimelineTurn): string {
  const name = turn.title?.trim() || base(turn.cwd) || turn.session.slice(0, 8);
  return [name, turn.agent, turn.machine_name].filter(Boolean).join(" · ");
}

/// Lays out turns newest-first on parallel vertical session lines.
export function layoutTimeline(input: TimelineLayoutInput): TimelineLayout {
  const nowMs = input.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const { turns, projects, selectedTurnKey, openSessionId } = input;

  if (!turns.length) {
    return { height: 0, textX: GUTTER + LANE + 6, points: [], promptKeys: [], notes: [], lines: [], waits: [], ticks: [] };
  }

  const rawMoments: RawMoment[] = [];
  const spans: TurnSpanRef[] = [];
  // Track each session's color and newest turn (for its one-time mono header).
  const sessionColor = new Map<string, string>();
  const newestTurnBySession = new Map<string, TimelineTurn>();

  for (const turn of turns) {
    const existing = newestTurnBySession.get(turn.session);
    if (!existing || turn.at > existing.at) {
      newestTurnBySession.set(turn.session, turn);
      sessionColor.set(turn.session, projectColorFor(turn, projects));
    }

    const tKey = turnKey(turn);
    const startMs = turn.at * 1000;
    const running = turn.ended_at === null;
    const endSec = running ? Math.max(nowSec, turn.at) : Math.max(turn.ended_at!, turn.at);
    const endMs = running ? Math.max(nowMs, startMs) : endSec * 1000;
    const durationSec = Math.max(0, endSec - turn.at);
    const durText = formatTurnDuration(durationSec);
    const detail = [
      turn.tools.length ? plural(turn.tools.length, "tool", "tools") : null,
      durText,
    ].filter(Boolean).join(" · ");

    const promptKey = `${tKey}:p`;
    const isUser = turn.from === "user";
    rawMoments.push({
      key: promptKey,
      turnKey: tKey,
      session: turn.session,
      turn,
      kind: "prompt",
      atMs: startMs,
      orderRank: 0,
      filled: isUser,
      radius: isUser ? 5 : 3.5,
      label: isUser ? (turn.text.trim() || "Prompt") : nonUserPromptLabel(turn.from),
      detail,
      tone: isUser ? "default" : "muted",
      asking: false,
    });

    turn.steers.forEach((steer, idx) => {
      rawMoments.push({
        key: `${tKey}:s:${idx}`,
        turnKey: tKey,
        session: turn.session,
        turn,
        kind: "steer",
        atMs: startMs + steer.at * 1000,
        orderRank: 1,
        filled: true,
        radius: 3.5,
        label: steer.text,
        detail: "",
        tone: "default",
        asking: false,
      });
    });

    const endKey = `${tKey}:e`;
    if (running) {
      const asking = turn.questions.some(q => q.answered === null);
      rawMoments.push({
        key: endKey,
        turnKey: tKey,
        session: turn.session,
        turn,
        kind: "now",
        atMs: endMs,
        orderRank: 2,
        filled: false,
        radius: 0,
        label: asking ? "Asks you" : "Working",
        detail: "",
        tone: asking ? "accent" : "muted",
        asking,
      });
    } else {
      const stop = stopLabel(turn.stop);
      const selected = selectedTurnKey === tKey;
      const reply = selected && turn.reply.trim() ? turn.reply.trim() : "";
      let label = "";
      let tone: MomentTone = "muted";
      if (stop && reply) {
        label = `${stop.text} · ${reply}`;
        tone = stop.tone;
      } else if (stop) {
        label = stop.text;
        tone = stop.tone;
      } else if (reply) {
        label = reply;
        tone = "muted";
      }

      rawMoments.push({
        key: endKey,
        turnKey: tKey,
        session: turn.session,
        turn,
        kind: "end",
        atMs: endMs,
        orderRank: 2,
        filled: false,
        radius: 3.5,
        label,
        detail: "",
        tone,
        asking: false,
      });
    }

    spans.push({
      turnKey: tKey,
      session: turn.session,
      fromKey: promptKey,
      toKey: endKey,
      startSec: turn.at,
      endSec,
      tools: turn.tools,
      questions: turn.questions,
    });
  }

  rawMoments.sort(
    (a, b) =>
      b.atMs - a.atMs
      || b.orderRank - a.orderRank
      || a.session.localeCompare(b.session),
  );

  // Determine which moment is the newest (topmost) for each session so it carries the mono header once.
  const newestMomentKeyBySession = new Map<string, string>();
  for (const m of rawMoments) {
    if (!newestMomentKeyBySession.has(m.session)) {
      newestMomentKeyBySession.set(m.session, m.key);
    }
  }

  const notes: TimelineNote[] = [];
  const yByKey = new Map<string, number>();
  const extent = new Map<string, { top: number; bottom: number }>();

  let y = 4;
  let prev: RawMoment | null = null;

  for (const m of rawMoments) {
    const gap = prev ? Math.max(0, prev.atMs - m.atMs) : 0;

    if (!prev || new Date(prev.atMs).toDateString() !== new Date(m.atMs).toDateString()) {
      notes.push({ key: `day:${m.key}`, y: y + 14, day: dayHeading(m.atMs, nowMs), quiet: null });
      y += 30;
    } else if (gap >= QUIET_MS) {
      notes.push({ key: `quiet:${m.key}`, y: y + 14, day: null, quiet: formatAgo(m.atMs, "short", prev.atMs) });
      y += 28;
    } else if (gap > 0) {
      y += Math.min(MAX_GAP_PX, Math.round(8 * Math.log2(1 + gap / 60_000)));
    }

    const hasHeader = newestMomentKeyBySession.get(m.session) === m.key;
    if (hasHeader) y += 17;

    const middle = y + 11;
    yByKey.set(m.key, middle);

    const span = extent.get(m.session);
    extent.set(m.session, { top: span ? Math.min(span.top, middle) : middle, bottom: span ? Math.max(span.bottom, middle) : middle });

    let rowH: number;
    if (m.kind === "prompt") {
      rowH = m.detail ? 40 : 26;
    } else if (m.kind === "steer" || m.kind === "now") {
      rowH = 24;
    } else {
      rowH = m.label ? 24 : 16;
    }
    y += rowH;
    prev = m;
  }

  // Assign lanes: sessions active over the same vertical stretch sit side by side;
  // reuse a lane once its previous session's line has ended.
  const laneBySession = new Map<string, number>();
  const laneEnds: number[] = [];

  for (const [session, span] of [...extent].sort((a, b) => a[1].top - b[1].top || a[0].localeCompare(b[0]))) {
    let chosen = laneEnds.findIndex(end => end < span.top - 16);
    if (chosen < 0) {
      if (laneEnds.length < MAX_LANES) {
        chosen = laneEnds.length;
      } else {
        // Overflow: share the lane that ends earliest.
        chosen = 0;
        for (let i = 1; i < laneEnds.length; i++) {
          if (laneEnds[i] < laneEnds[chosen]) chosen = i;
        }
      }
    }
    laneEnds[chosen] = Math.max(laneEnds[chosen] ?? 0, span.bottom);
    laneBySession.set(session, chosen);
  }

  const laneCount = Math.max(1, laneEnds.length);
  const textX = GUTTER + laneCount * LANE + 6;
  const xOf = (session: string) => GUTTER + (laneBySession.get(session) ?? 0) * LANE;
  const colorOf = (session: string) => sessionColor.get(session) ?? UNPROJECTED_COLOR;
  const isFaint = (session: string) => openSessionId !== null && openSessionId !== session;

  const lines: TimelineLine[] = [...extent].map(([session, span]) => ({
    key: `line:${session}`,
    session,
    x: xOf(session),
    top: span.top,
    bottom: span.bottom,
    color: colorOf(session),
    working: false,
    faint: isFaint(session),
  }));

  const waits: TimelineWaitSpan[] = [];
  const ticks: TimelineTick[] = [];

  for (const span of spans) {
    const bottom = yByKey.get(span.fromKey);
    const top = yByKey.get(span.toKey);
    if (bottom === undefined || top === undefined) continue;

    const x = xOf(span.session);
    const color = colorOf(span.session);
    const faint = isFaint(span.session);
    const dur = Math.max(1, span.endSec - span.startSec);

    lines.push({
      key: `work:${span.turnKey}`,
      session: span.session,
      x,
      top,
      bottom,
      color,
      working: true,
      faint,
    });

    span.tools.forEach((toolSec, idx) => {
      const frac = Math.min(1, Math.max(0, toolSec / dur));
      const tickY = bottom - (bottom - top) * frac;
      ticks.push({
        key: `tick:${span.turnKey}:${idx}`,
        session: span.session,
        x,
        y: tickY,
        color,
        faint,
      });
    });

    span.questions.forEach((q, idx) => {
      const qStart = Math.min(dur, Math.max(0, q.asked));
      const qEnd = Math.min(dur, Math.max(qStart, q.answered ?? dur));
      const qBottom = bottom - (bottom - top) * (qStart / dur);
      const qTop = bottom - (bottom - top) * (qEnd / dur);
      if (qBottom - qTop >= 1) {
        waits.push({
          key: `wait:${span.turnKey}:${idx}`,
          session: span.session,
          x,
          top: qTop,
          bottom: qBottom,
          faint,
        });
      }
    });
  }

  const points: TimelinePoint[] = rawMoments.map(m => {
    const header = newestMomentKeyBySession.get(m.session) === m.key
      ? sessionHeaderText(newestTurnBySession.get(m.session) ?? m.turn)
      : null;
    return {
      key: m.key,
      turnKey: m.turnKey,
      session: m.session,
      turn: m.turn,
      kind: m.kind,
      atMs: m.atMs,
      x: xOf(m.session),
      y: yByKey.get(m.key) ?? 0,
      color: colorOf(m.session),
      faint: isFaint(m.session),
      filled: m.filled,
      radius: m.radius,
      label: m.label,
      detail: m.detail,
      tone: m.tone,
      header,
      asking: m.asking,
    };
  });

  const promptKeys = points.filter(p => p.kind === "prompt").map(p => p.turnKey);

  return {
    height: y + 20,
    textX,
    points,
    promptKeys,
    notes,
    lines,
    waits,
    ticks,
  };
}

/// Returns only the layout elements intersecting `[scrollTop - overscan, scrollTop + viewportHeight + overscan]`,
/// clipping vertical lines to the visible band so 2,000+ turns stay smooth.
export function visibleTimelineSlice(
  layout: TimelineLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 320,
): TimelineSlice {
  const minY = Math.max(0, scrollTop - overscan);
  const maxY = scrollTop + Math.max(viewportHeight, 400) + overscan;

  const points = layout.points.filter(p => p.y >= minY - 40 && p.y <= maxY + 40);
  const notes = layout.notes.filter(n => n.y >= minY && n.y <= maxY);
  const ticks = layout.ticks.filter(t => t.y >= minY && t.y <= maxY);

  const lines: TimelineLine[] = [];
  for (const line of layout.lines) {
    if (line.bottom < minY || line.top > maxY) continue;
    lines.push({
      ...line,
      top: Math.max(line.top, minY),
      bottom: Math.min(line.bottom, maxY),
    });
  }

  const waits: TimelineWaitSpan[] = [];
  for (const wait of layout.waits) {
    if (wait.bottom < minY || wait.top > maxY) continue;
    waits.push({
      ...wait,
      top: Math.max(wait.top, minY),
      bottom: Math.min(wait.bottom, maxY),
    });
  }

  return { points, notes, lines, waits, ticks };
}

/// Matches a Timeline turn to an entry index inside a loaded transcript (`page.entries`, offset `page.earlier`).
/// Prefers exact `sent_at === turn.at`; falls back to normalized prompt text when entries are undated.
export function findTurnEntryIndex(
  entries: readonly { kind: string; text: string; sent_at?: number | null }[],
  earlier: number,
  turn: Pick<TimelineTurn, "at" | "text" | "from">,
): number | null {
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === "user" && entry.sent_at === turn.at) {
      return earlier + i;
    }
  }

  // Fallback for undated external/saved sessions when we know the user's prompt text.
  const needle = normalizeWords(turn.text);
  if (turn.from !== "user" || !needle) return null;

  const hasDated = entries.some(e => e.kind === "user" && typeof e.sent_at === "number" && e.sent_at > 0);
  if (hasDated) return null;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind !== "user") continue;
    const hay = normalizeWords(entry.text);
    if (hay === needle || hay.includes(needle) || (hay.length >= 16 && needle.startsWith(hay))) {
      return earlier + i;
    }
  }

  return null;
}

function normalizeWords(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}
