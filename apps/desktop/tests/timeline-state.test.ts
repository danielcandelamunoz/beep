import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  findTurnEntryIndex,
  formatTurnDuration,
  layoutHorizontalTimeline,
  machineRefreshSince,
  mergeTimelineTurns,
  oldestTurnAt,
  turnKey,
  visibleSessionRows,
  type TimelineProjectColor,
  type TimelineTurn,
} from "../src/stores/timeline/timeline-state.ts";

const NOW_SEC = 1_764_504_000;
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

describe("layoutHorizontalTimeline rows, axis gaps, filters, and bars", () => {
  it("orders asking and working sessions first, keeps moved sessions on one row, and colors by project", () => {
    const turns = [
      makeTurn({ session: "idle-1", at: NOW_SEC - 100, ended_at: NOW_SEC - 40, cwd: "/tmp/scratch" }),
      makeTurn({
        session: "asking-1",
        at: NOW_SEC - 180,
        ended_at: null,
        stop: null,
        questions: [{ asked: 60, answered: null }],
        steers: [{ at: 30, text: "Keep API" }],
      }),
      makeTurn({
        session: "moved",
        at: NOW_SEC - 150,
        ended_at: null,
        stop: null,
        machine_id: "m-gpu",
        machine_name: "gpu-box",
        cwd: "/srv/web",
      }),
      makeTurn({
        session: "moved",
        at: NOW_SEC - 500,
        ended_at: NOW_SEC - 420,
        machine_id: "m-build",
        machine_name: "build-box",
        cwd: "/srv/app",
      }),
      makeTurn({
        session: "failed-1",
        at: NOW_SEC - 220,
        ended_at: NOW_SEC - 160,
        stop: "failed",
        from: "agent",
        text: "",
      }),
    ];

    const layout = layoutHorizontalTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: turnKey(turns[1]),
      openSessionId: "asking-1",
      filter: "all",
      pxPerMin: 11,
      nowMs: NOW_MS,
    });

    assert.deepEqual(layout.counts, { all: 4, active: 2, attention: 2 });
    assert.deepEqual(
      layout.rows.map(r => r.session),
      ["asking-1", "moved", "failed-1", "idle-1"],
    );

    const movedRow = layout.rows.find(r => r.session === "moved")!;
    assert.equal(movedRow.bars.length, 2, "moved session keeps both turns on one horizontal row");
    assert.ok(movedRow.baselineLeft !== null && movedRow.baselineWidth > 0);
    assert.equal(movedRow.color, "#6FA8DC");
    assert.equal(movedRow.faint, true);

    const askingRow = layout.rows[0];
    assert.equal(askingRow.state, "asking");
    assert.equal(askingRow.open, true);
    assert.equal(askingRow.bars[0].selected, true);
    assert.equal(askingRow.bars[0].waits.length, 1);
    assert.equal(askingRow.bars[0].steerPcts.length, 1);
    assert.equal(askingRow.bars[0].toolPcts.length, 3);

    const failedRow = layout.rows.find(r => r.session === "failed-1")!;
    assert.equal(failedRow.bars[0].nonUser, true);
    assert.equal(failedRow.bars[0].label, "Subagent reported");
    assert.equal(failedRow.bars[0].failed, true);

    const idleRow = layout.rows.find(r => r.session === "idle-1")!;
    assert.equal(idleRow.color, "var(--muted)");
  });

  it("filters active and attention sessions and collapses quiet stretches >= 45 min", () => {
    const turns = [
      makeTurn({ session: "live", at: NOW_SEC - 120, ended_at: null, stop: null }),
      makeTurn({ session: "old", at: NOW_SEC - 4 * 3600, ended_at: NOW_SEC - 4 * 3600 + 60, from: "node", text: "" }),
      makeTurn({ session: "err", at: NOW_SEC - 200, ended_at: NOW_SEC - 150, stop: "failed" }),
    ];

    const all = layoutHorizontalTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      filter: "all",
      pxPerMin: 11,
      nowMs: NOW_MS,
    });
    assert.equal(all.gaps.length, 1, "quiet stretch >= 45 min collapses into one gap band");
    assert.match(all.gaps[0].label, /h quiet/);
    const oldBar = all.rows.find(r => r.session === "old")!.bars[0];
    assert.equal(oldBar.label, "Continued after restart");

    const active = layoutHorizontalTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      filter: "active",
      pxPerMin: 11,
      nowMs: NOW_MS,
    });
    assert.deepEqual(active.rows.map(r => r.session), ["live"]);

    const attention = layoutHorizontalTimeline({
      turns,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      filter: "attention",
      pxPerMin: 11,
      nowMs: NOW_MS,
    });
    assert.deepEqual(attention.rows.map(r => r.session), ["err"]);
  });

  it("virtualizes 200 sessions / 2,000 turns cleanly to visible rows", () => {
    const many: TimelineTurn[] = [];
    for (let i = 0; i < 2000; i++) {
      many.push(makeTurn({
        session: `s-${i % 200}`,
        at: NOW_SEC - i * 180,
        ended_at: NOW_SEC - i * 180 + 40,
        tools: [10, 25],
      }));
    }

    const layout = layoutHorizontalTimeline({
      turns: many,
      projects: PROJECTS,
      selectedTurnKey: null,
      openSessionId: null,
      filter: "all",
      pxPerMin: 11,
      nowMs: NOW_MS,
    });

    assert.equal(layout.rows.length, 200);
    const slice = visibleSessionRows(layout, 2200, 320, 4);
    assert.ok(slice.rows.length > 0 && slice.rows.length <= 20, `expected small row slice, got ${slice.rows.length}`);
    assert.equal(slice.offsetTop, slice.startIndex * layout.rowHeight);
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
