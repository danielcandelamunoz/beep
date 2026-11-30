import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  findTurnEntryIndex,
  formatTurnDuration,
  layoutTimeline,
  machineRefreshSince,
  mergeTimelineTurns,
  oldestTurnAt,
  turnKey,
  visibleTimelineSlice,
  type TimelineProjectColor,
  type TimelineTurn,
} from "../src/stores/timeline/timeline-state.ts";

const NOW_SEC = 1_764_504_000; // 2025-11-30 12:00:00 UTC
const NOW_MS = NOW_SEC * 1000;

const PROJECTS: TimelineProjectColor[] = [
  {
    name: "acme/app",
    color: "#F07A6A",
    folders: [{ machine_id: "m-build", folder: "/srv/app" }],
  },
  {
    name: "acme/web",
    color: "#6FA8DC",
    folders: [{ machine_id: "m-gpu", folder: "/srv/web" }],
  },
];

function makeTurn(partial: Partial<TimelineTurn> & Pick<TimelineTurn, "session" | "at">): TimelineTurn {
  return {
    machine_id: "m-build",
    machine_name: "build-box",
    agent: "claude",
    cwd: "/srv/app",
    title: "Build timeline",
    from: "user",
    text: "Implement the feature",
    ended_at: partial.at + 90,
    stop: "end_turn",
    tools: [10, 35, 70],
    questions: [],
    steers: [],
    reply: "Implemented and verified.",
    ...partial,
  };
}

describe("timeline-state merging and cursors", () => {
  it("deduplicates by (machine_id, session, at) and sorts newest first", () => {
    const a = makeTurn({ session: "s1", at: NOW_SEC - 300, ended_at: null, stop: null });
    const aDone = makeTurn({ session: "s1", at: NOW_SEC - 300, ended_at: NOW_SEC - 200, stop: "end_turn" });
    const b = makeTurn({ session: "s2", at: NOW_SEC - 100 });

    const merged = mergeTimelineTurns([a], [b, aDone]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].session, "s2");
    assert.equal(merged[1].ended_at, NOW_SEC - 200);
    assert.equal(oldestTurnAt(merged), NOW_SEC - 300);
  });

  it("picks oldest running turn else newest turn for live machine refresh cursor", () => {
    const turns = [
      makeTurn({ machine_id: "m1", session: "s1", at: NOW_SEC - 500, ended_at: NOW_SEC - 400 }),
      makeTurn({ machine_id: "m1", session: "s2", at: NOW_SEC - 200, ended_at: null, stop: null }),
      makeTurn({ machine_id: "m1", session: "s3", at: NOW_SEC - 80, ended_at: null, stop: null }),
      makeTurn({ machine_id: "m2", session: "s4", at: NOW_SEC - 150, ended_at: NOW_SEC - 100 }),
    ];

    assert.equal(machineRefreshSince(turns, "m1"), NOW_SEC - 200);
    assert.equal(machineRefreshSince(turns, "m2"), NOW_SEC - 150);
    assert.equal(machineRefreshSince(turns, "m-other"), null);
  });
});

describe("layoutTimeline geometry, lanes, and visual marks", () => {
  it("places overlapping sessions in adjacent lanes and reuses lanes once a session ends", () => {
    // s1 active [NOW-180, NOW-60], s2 active [NOW-120, NOW-30] (overlaps s1),
    // s3 active [NOW-400, NOW-350] (does not overlap s1 or s2 -> reuses lane 0).
    const turns = [
      makeTurn({ session: "s2", at: NOW_SEC - 120, ended_at: NOW_SEC - 30, machine_id: "m-gpu", machine_name: "gpu-box", cwd: "/srv/web", agent: "codex" }),
      makeTurn({ session: "s1", at: NOW_SEC - 180, ended_at: NOW_SEC - 60 }),
      makeTurn({ session: "s3", at: NOW_SEC - 400, ended_at: NOW_SEC - 350, cwd: "/tmp/scratch" }),
    ];

    const layout = layoutTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      nowMs: NOW_MS,
    });

    const lineBySess = new Map(layout.lines.filter(l => !l.working).map(l => [l.session, l]));
    assert.notEqual(lineBySess.get("s1")!.x, lineBySess.get("s2")!.x, "overlapping sessions occupy separate lanes");
    assert.equal(lineBySess.get("s3")!.x, lineBySess.get("s2")!.x, "ended lane is reused for older non-overlapping session");
    assert.equal(lineBySess.get("s1")!.color, "#F07A6A");
    assert.equal(lineBySess.get("s2")!.color, "#6FA8DC");
    assert.equal(lineBySess.get("s3")!.color, "var(--muted)");

    // Session header appears exactly once per session, at its newest moment.
    const headers = layout.points.filter(p => p.header !== null);
    assert.equal(headers.length, 3);
    assert.ok(headers.some(p => p.session === "s1" && p.header?.includes("claude") && p.header.includes("build-box")));
  });

  it("keeps a moved session on one vertical line and marks non-open sessions faint", () => {
    const turns = [
      makeTurn({ session: "moved", at: NOW_SEC - 60, machine_id: "m-gpu", machine_name: "gpu-box", cwd: "/srv/web" }),
      makeTurn({ session: "moved", at: NOW_SEC - 300, machine_id: "m-build", machine_name: "build-box", cwd: "/srv/app" }),
      makeTurn({ session: "other", at: NOW_SEC - 120 }),
    ];

    const layout = layoutTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: turnKey(turns[0]),
      openSessionId: "moved",
      nowMs: NOW_MS,
    });

    const sessionLines = layout.lines.filter(l => !l.working);
    assert.equal(sessionLines.length, 2, "same session id across machines shares one line");
    const movedLine = sessionLines.find(l => l.session === "moved")!;
    const otherLine = sessionLines.find(l => l.session === "other")!;
    assert.equal(movedLine.faint, false);
    assert.equal(otherLine.faint, true);

    // Selected turn shows its reply on the end dot; unselected ordinary turn has no end label.
    const selectedEnd = layout.points.find(p => p.turnKey === turnKey(turns[0]) && p.kind === "end")!;
    const unselectedEnd = layout.points.find(p => p.turnKey === turnKey(turns[2]) && p.kind === "end")!;
    assert.equal(selectedEnd.label, "Implemented and verified.");
    assert.equal(unselectedEnd.label, "");
  });

  it("draws question waits, tool ticks, steers, non-user turns, error stops, quiet gaps, and day headings", () => {
    const turns = [
      makeTurn({
        session: "live",
        at: NOW_SEC - 120,
        ended_at: null,
        stop: null,
        tools: [15, 45],
        questions: [{ asked: 30, answered: null }],
        steers: [{ at: 20, text: "Keep the existing API" }],
      }),
      makeTurn({
        session: "failed",
        at: NOW_SEC - 180,
        ended_at: NOW_SEC - 140,
        from: "agent",
        text: "",
        stop: "failed",
        tools: [],
      }),
      makeTurn({
        session: "earlier",
        at: NOW_SEC - 3 * 3600, // > 45 min gap -> quiet note
        ended_at: NOW_SEC - 3 * 3600 + 45,
        from: "node",
        text: "",
      }),
      makeTurn({
        session: "yesterday",
        at: NOW_SEC - 26 * 3600, // previous day -> day heading
        ended_at: NOW_SEC - 26 * 3600 + 30,
      }),
    ];

    const layout = layoutTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      nowMs: NOW_MS,
    });

    const liveHead = layout.points.find(p => p.session === "live" && p.kind === "now")!;
    assert.equal(liveHead.asking, true);
    assert.equal(liveHead.label, "Asks you");
    assert.equal(liveHead.tone, "accent");

    const steer = layout.points.find(p => p.kind === "steer")!;
    assert.equal(steer.label, "Keep the existing API");
    assert.equal(steer.filled, true);

    assert.equal(layout.waits.length, 1, "permission question wait span is emitted");
    assert.equal(layout.ticks.filter(t => t.session === "live").length, 2, "tool ticks emitted");

    const agentPrompt = layout.points.find(p => p.session === "failed" && p.kind === "prompt")!;
    assert.equal(agentPrompt.filled, false);
    assert.equal(agentPrompt.label, "Subagent reported");
    const failedEnd = layout.points.find(p => p.session === "failed" && p.kind === "end")!;
    assert.equal(failedEnd.label, "Failed");
    assert.equal(failedEnd.tone, "err");

    const nodePrompt = layout.points.find(p => p.session === "earlier" && p.kind === "prompt")!;
    assert.equal(nodePrompt.label, "Continued after restart");

    assert.ok(layout.notes.some(n => n.quiet !== null), "quiet gap note emitted for >= 45 min");
    assert.ok(layout.notes.filter(n => n.day !== null).length >= 2, "day headings emitted across days");
  });

  it("virtualizes 2,000 turns cleanly to a small viewport slice", () => {
    const many: TimelineTurn[] = [];
    for (let i = 0; i < 2000; i++) {
      many.push(makeTurn({
        session: `s-${i % 8}`,
        at: NOW_SEC - i * 180,
        ended_at: NOW_SEC - i * 180 + 40,
        tools: [10, 25],
      }));
    }

    const layout = layoutTimeline({
      turns: many,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      nowMs: NOW_MS,
    });

    assert.equal(layout.promptKeys.length, 2000);
    const slice = visibleTimelineSlice(layout, 2000, 700, 250);
    assert.ok(slice.points.length > 0 && slice.points.length < 80, `expected small visible slice, got ${slice.points.length}`);
    assert.ok(slice.lines.every(l => l.top >= 1750 && l.bottom <= 2950), "visible lines are clipped to viewport band");
  });
});

describe("findTurnEntryIndex and formatting", () => {
  it("matches exact sent_at first, and falls back to normalized prompt text for undated sessions", () => {
    const dated = [
      { kind: "user", text: "first prompt", sent_at: 1000 },
      { kind: "agent", text: "ok", sent_at: 1020 },
      { kind: "user", text: "second prompt", sent_at: 2000 },
    ];
    assert.equal(
      findTurnEntryIndex(dated, 10, { at: 2000, text: "second prompt", from: "user" }),
      12,
    );
    assert.equal(
      findTurnEntryIndex(dated, 10, { at: 500, text: "second prompt", from: "user" }),
      null,
      "does not fall back to wrong turn when entries are dated",
    );

    const undated = [
      { kind: "user", text: "<beep-context>info</beep-context>\n  Fix   the flaky test " },
      { kind: "agent", text: "Done" },
    ];
    assert.equal(
      findTurnEntryIndex(undated, 4, { at: 9999, text: "Fix the flaky test", from: "user" }),
      4,
    );
  });

  it("formats turn durations concisely", () => {
    assert.equal(formatTurnDuration(0), null);
    assert.equal(formatTurnDuration(42), "42 s");
    assert.equal(formatTurnDuration(180), "3 min");
    assert.equal(formatTurnDuration(4200), "1 h 10 m");
  });
});
