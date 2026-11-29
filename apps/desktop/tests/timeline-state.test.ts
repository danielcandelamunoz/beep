import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTimeline,
  estimateRemainingMs,
  formatDuration,
  workflowMedians,
  xAt,
  type TimelineFilter,
  type TimelinePr,
  type TimelineProject,
  type TimelineRun,
  type TimelineSession,
} from "../src/stores/timeline/timeline-state.ts";

const NOW = Date.UTC(2026, 10, 29, 14, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

const DEFAULT_FILTER: TimelineFilter = {
  project: null,
  onlyNeedYou: false,
  showAgents: true,
  showEtas: true,
  showShipped: true,
};

const PROJECTS: TimelineProject[] = [
  { id: "p1", name: "acme/app", repo: "acme/app", color: "#5e6ad2", folders: [{ machine_id: "m1", folder: "/srv/app" }] },
  { id: "p2", name: "acme/web", repo: "acme/web", color: "#4cb782", folders: [{ machine_id: "m2", folder: "/srv/web" }] },
];

const makePr = (overrides: Partial<TimelinePr>): TimelinePr => ({
  key: "acme/app:1",
  project: "acme/app",
  projectId: "p1",
  host: "github.com",
  repo: "acme/app",
  number: 1,
  title: "fix: sample pr",
  url: "https://github.com/acme/app/pull/1",
  draft: false,
  authored: true,
  reviewRequested: false,
  review: "none",
  checksFailing: false,
  hasStatusMetadata: true,
  openedAt: NOW - 60 * MIN,
  updatedAt: NOW - 5 * MIN,
  branch: "feat/sample",
  ...overrides,
});

const makeRun = (overrides: Partial<TimelineRun>): TimelineRun => ({
  key: "gh#10",
  id: 10,
  number: 10,
  project: "acme/app",
  projectId: "p1",
  host: "github.com",
  workflow: "ci",
  title: "CI",
  branch: "feat/sample",
  event: "pull_request",
  state: "passed",
  url: "https://github.com/acme/app/actions/runs/10",
  startedAt: NOW - 50 * MIN,
  finishedAt: NOW - 40 * MIN,
  progress: null,
  pullRequests: [1],
  ...overrides,
});

const makeSession = (overrides: Partial<TimelineSession>): TimelineSession => ({
  key: "m1:claude:s1",
  machineId: "m1",
  machineName: "build-box",
  id: "s1",
  agent: "claude",
  title: "Sample session",
  cwd: "/srv/app",
  status: "working",
  doing: "running tests",
  startedAt: NOW - 30 * MIN,
  lastActivity: NOW - MIN,
  external: false,
  asking: false,
  questionText: null,
  branch: "feat/sample",
  repo: "acme/app",
  mainFolder: "/srv/app",
  linkedPrUrl: null,
  ...overrides,
});

describe("timeline-state", () => {
  it("computes rolling medians per workflow and projects remaining ETA", () => {
    const runs = [
      makeRun({ key: "r1", id: 1, startedAt: NOW - 90 * MIN, finishedAt: NOW - 82 * MIN }), // 8m
      makeRun({ key: "r2", id: 2, startedAt: NOW - 70 * MIN, finishedAt: NOW - 58 * MIN }), // 12m
      makeRun({ key: "r3", id: 3, startedAt: NOW - 50 * MIN, finishedAt: NOW - 40 * MIN }), // 10m
      makeRun({ key: "r4", id: 4, state: "failed", startedAt: NOW - 30 * MIN, finishedAt: NOW - 29 * MIN }), // ignored
    ];
    const medians = workflowMedians(runs);
    assert.equal(medians.get("acme/app\nci"), 10 * MIN);

    const running = makeRun({ key: "r5", id: 5, state: "running", startedAt: NOW - 4 * MIN, finishedAt: null });
    assert.equal(estimateRemainingMs(running, medians, NOW), 6 * MIN);
  });

  it("groups PRs by urgency, matches sessions by branch, and flags failing PRs with no agent", () => {
    const prs = [
      makePr({ key: "acme/app:101", number: 101, title: "failing without agent", checksFailing: true, branch: "fix/broken" }),
      makePr({ key: "acme/app:102", number: 102, title: "needs review", reviewRequested: true, branch: "feat/review" }),
      makePr({ key: "acme/app:103", number: 103, title: "ready to land", review: "approved", branch: "feat/ready" }),
      makePr({ key: "acme/app:104", number: 104, title: "checks running", branch: "feat/running" }),
      makePr({ key: "acme/app:105", number: 105, title: "draft pr", draft: true, branch: "wip/draft" }),
    ];
    const runs = [
      makeRun({ key: "r-hist", id: 1, workflow: "test", branch: "main", event: "push", state: "passed", pullRequests: [], startedAt: NOW - 40 * MIN, finishedAt: NOW - 30 * MIN }),
      makeRun({ key: "r-fail", id: 2, workflow: "clippy", branch: "fix/broken", state: "failed", pullRequests: [101], startedAt: NOW - 20 * MIN, finishedAt: NOW - 15 * MIN }),
      makeRun({ key: "r-run", id: 3, workflow: "test", branch: "feat/running", state: "running", pullRequests: [104], startedAt: NOW - 3 * MIN, finishedAt: null, progress: { job: "unit", jobsDone: 2, jobs: 4, stepName: null } }),
    ];
    const sessions = [
      makeSession({ key: "m1:claude:s-ready", id: "s-ready", branch: "feat/ready", status: "idle" }),
      makeSession({ key: "m1:codex:s-solo", id: "s-solo", agent: "codex", branch: "feat/new-work", status: "working", title: "New branch work" }),
    ];

    const model = buildTimeline({ now: NOW, projects: PROJECTS, prs, runs, sessions, filter: DEFAULT_FILTER, pxPerMin: 5 });

    const ids = model.groups.map(g => g.id);
    assert.deepEqual(ids, ["failing", "review", "ready", "running", "working", "drafts", "shipped"]);

    const failing = model.groups.find(g => g.id === "failing")!;
    assert.equal(failing.rows[0].prNumber, 101);
    assert.equal(failing.rows[0].needYou, true);
    assert.equal(failing.rows[0].statusSub, "agent on another branch");

    const ready = model.groups.find(g => g.id === "ready")!;
    assert.equal(ready.rows[0].agent?.sessionId, "s-ready");

    const running = model.groups.find(g => g.id === "running")!;
    assert.equal(running.rows[0].progressPct, 50);
    assert.ok(running.rows[0].segments.some(s => s.kind === "eta-ci"), "adds projected ETA segment");

    const working = model.groups.find(g => g.id === "working")!;
    assert.equal(working.rows[0].kind, "session");
    assert.equal(working.rows[0].agent?.sessionId, "s-solo");

    assert.equal(model.summary.failingNoAgent, 1);
    assert.equal(model.summary.inReview, 1);
    assert.equal(model.summary.ready, 1);
    assert.equal(model.summary.landedCount, 1);
    assert.equal(model.pins.length, 1);
  });

  it("filters by project, onlyNeedYou, and keeps allProjectNames intact", () => {
    const prs = [
      makePr({ key: "acme/app:1", project: "acme/app", number: 1, checksFailing: true }),
      makePr({ key: "acme/web:2", project: "acme/web", projectId: "p2", repo: "acme/web", number: 2, draft: true }),
    ];
    const webOnly = buildTimeline({
      now: NOW,
      projects: PROJECTS,
      prs,
      runs: [],
      sessions: [],
      filter: { ...DEFAULT_FILTER, project: "acme/web" },
      pxPerMin: 5,
    });
    assert.equal(webOnly.groups.length, 1);
    assert.equal(webOnly.groups[0].rows[0].project, "acme/web");
    assert.deepEqual(webOnly.allProjectNames, ["acme/app", "acme/web"]);

    const needOnly = buildTimeline({
      now: NOW,
      projects: PROJECTS,
      prs,
      runs: [],
      sessions: [],
      filter: { ...DEFAULT_FILTER, onlyNeedYou: true },
      pxPerMin: 5,
    });
    assert.equal(needOnly.groups.length, 1);
    assert.equal(needOnly.groups[0].id, "failing");
  });

  it("places asking sessions into the failing/attention group and formats durations", () => {
    const asking = makeSession({
      key: "m1:claude:ask",
      id: "ask",
      branch: "feat/ask",
      status: "asking",
      asking: true,
      questionText: "Allow cargo test?",
    });
    const model = buildTimeline({
      now: NOW,
      projects: PROJECTS,
      prs: [],
      runs: [],
      sessions: [asking],
      filter: DEFAULT_FILTER,
      pxPerMin: 6,
    });
    assert.equal(model.groups[0].id, "failing");
    assert.equal(model.groups[0].rows[0].statusText, "Asks you");
    assert.equal(model.summary.asking, 1);
    assert.equal(xAt(model, NOW), model.nowX);
    assert.equal(formatDuration(90 * MIN), "1h 30m");
    assert.equal(formatDuration(45_000), "45s");
  });

  it("handles null startedAt queued runs, zero timestamps, same-second runs, and duplicate PR refs", () => {
    const pr = makePr({ key: "acme/app:7", number: 7, openedAt: 0, updatedAt: NOW - 30 * MIN, branch: "feat/q" });
    const runs = [
      makeRun({ key: "r-old", id: 1, branch: "feat/q", state: "passed", pullRequests: [7, 7], startedAt: NOW - 20 * MIN, finishedAt: NOW - 20 * MIN }),
      makeRun({ key: "r-queued", id: 2, branch: "feat/q", state: "queued", pullRequests: [7], startedAt: null, finishedAt: null }),
      makeRun({ key: "r-main-q", id: 3, branch: "main", event: "push", state: "queued", pullRequests: [], startedAt: null, finishedAt: null }),
    ];
    const model = buildTimeline({ now: NOW, projects: PROJECTS, prs: [pr], runs, sessions: [], filter: DEFAULT_FILTER, pxPerMin: 5 });

    // Queued main run is kept in shipping
    const shipping = model.groups.find(g => g.id === "shipping");
    assert.ok(shipping, "queued main push run stays visible in shipping");

    // PR row is in running (queued), with deduped same-second passed run + queued run near now
    const running = model.groups.find(g => g.id === "running")!;
    assert.equal(running.rows[0].statusText, "queued");
    const runSegs = running.rows[0].segments.filter(s => s.id.startsWith("run:"));
    assert.equal(runSegs.length, 2);
    assert.equal(runSegs[1].from, NOW - MIN);
    assert.ok(model.minAt >= NOW - 4 * HOUR, "zero openedAt does not collapse minAt to 12h ago");
  });

  it("preserves real timestamps when clamping segments and clamps long ETAs to maxAt", () => {
    const pr = makePr({ key: "acme/app:9", number: 9, openedAt: NOW - 20 * HOUR, updatedAt: NOW - 15 * HOUR, review: "approved" });
    const longHist = makeRun({ key: "r-long", id: 1, workflow: "slow", state: "passed", pullRequests: [], branch: "main", event: "schedule", startedAt: NOW - 10 * HOUR, finishedAt: NOW - 7 * HOUR }); // 3h median
    const active = makeRun({ key: "r-act", id: 2, workflow: "slow", state: "running", pullRequests: [], branch: "main", event: "push", startedAt: NOW - 5 * MIN, finishedAt: null });

    const model = buildTimeline({ now: NOW, projects: PROJECTS, prs: [pr], runs: [longHist, active], sessions: [], filter: DEFAULT_FILTER, pxPerMin: 5 });

    const ready = model.groups.find(g => g.id === "ready")!;
    const waitSeg = ready.rows[0].segments[0];
    assert.equal(waitSeg.clampedLeft, true);
    assert.equal(waitSeg.from, NOW - 20 * HOUR, "real from timestamp preserved for tooltips");
    assert.equal(waitSeg.drawFrom, model.minAt, "drawFrom clamped to minAt");
    assert.equal(ready.summary, "longest ready 20h");

    const shipping = model.groups.find(g => g.id === "shipping")!;
    const etaSeg = shipping.rows[0].segments.find(s => s.kind === "eta")!;
    assert.equal(etaSeg.clampedRight, true);
    assert.equal(etaSeg.drawTo, model.maxAt);
    assert.ok(shipping.rows[0].callout!.at <= model.maxAt);
  });

  it("prefers live sessions over idle ones on the same branch and avoids falsely marking bare PRs green", () => {
    const pr = makePr({ key: "acme/app:11", number: 11, branch: "feat/shared", hasStatusMetadata: false });
    const sessions = [
      makeSession({ key: "m1:claude:old", id: "old", branch: "feat/shared", status: "idle", lastActivity: NOW - 30 * MIN }),
      makeSession({ key: "m1:codex:live", id: "live", agent: "codex", branch: "feat/shared", status: "working", lastActivity: NOW - MIN }),
    ];
    const model = buildTimeline({ now: NOW, projects: PROJECTS, prs: [pr], runs: [], sessions, filter: DEFAULT_FILTER, pxPerMin: 5 });
    const ready = model.groups.find(g => g.id === "ready")!;
    assert.equal(ready.rows[0].agent?.sessionId, "live", "active session wins over older idle session");
    assert.equal(ready.rows[0].statusSub, "no checks yet");
    assert.equal(ready.rows[0].needYou, false);
  });
});
