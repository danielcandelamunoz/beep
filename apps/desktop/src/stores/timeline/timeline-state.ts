// Pure state, grouping, ETA math, and horizontal Gantt geometry for the Timeline screen.
// Zero DOM or Tauri imports so it can be unit-tested directly.

export type TimelineGroupId =
  | "shipping"
  | "failing"
  | "review"
  | "ready"
  | "running"
  | "working"
  | "drafts"
  | "shipped";

export type SegmentKind =
  | "ci-pass"
  | "ci-run"
  | "ci-fail"
  | "ready"
  | "queue"
  | "deploy"
  | "review"
  | "idle"
  | "eta"
  | "eta-ci";

export type StatusTone = "ship" | "queue" | "ok" | "err" | "warn" | "muted";

export interface TimelineProject {
  id: string | null;
  name: string;
  repo: string | null;
  color: string;
  folders: readonly { machine_id: string; folder: string }[];
}

export interface TimelinePr {
  key: string;
  project: string;
  projectId: string | null;
  host: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  authored: boolean;
  reviewRequested: boolean;
  review: "none" | "approved" | "changes_requested";
  checksFailing: boolean;
  /// True when review/check status came from `git_items` (false for bare `center_project_lists` rows).
  hasStatusMetadata: boolean;
  openedAt: number;
  updatedAt: number;
  branch: string | null;
}

export interface TimelineRunProgress {
  job: string;
  jobsDone: number;
  jobs: number;
  stepName: string | null;
}

export interface TimelineRun {
  key: string;
  id: number;
  number: number;
  project: string;
  projectId: string | null;
  host: string | null;
  workflow: string;
  title: string;
  branch: string;
  event: string;
  state: string;
  url: string;
  startedAt: number | null;
  finishedAt: number | null;
  progress: TimelineRunProgress | null;
  pullRequests: readonly number[];
}

export interface TimelineSession {
  key: string;
  machineId: string;
  machineName: string;
  id: string;
  agent: string;
  title: string | null;
  cwd: string;
  status: string;
  doing: string | null;
  startedAt: number;
  lastActivity: number;
  external: boolean;
  asking: boolean;
  questionText: string | null;
  branch: string | null;
  repo: string | null;
  mainFolder: string | null;
  linkedPrUrl: string | null;
}

export interface TimelineFilter {
  project: string | null;
  onlyNeedYou: boolean;
  showAgents: boolean;
  showEtas: boolean;
  showShipped: boolean;
}

export interface TimelineSegment {
  id: string;
  kind: SegmentKind;
  /// Real unclamped timestamps, used for hover tooltips and summaries.
  from: number;
  to: number;
  /// Clamped timestamps within `[minAt, maxAt]`, used for canvas rendering.
  drawFrom: number;
  drawTo: number;
  label: string;
  title: string;
  desc: string;
  stateLabel: string;
  runId: number | null;
  runHost: string | null;
  clampedLeft: boolean;
  clampedRight: boolean;
}

export interface AgentActivitySpan {
  id: string;
  kind: "work" | "asking";
  live: boolean;
  /// Real unclamped timestamps, used for hover tooltips.
  from: number;
  to: number;
  /// Clamped timestamps within `[minAt, maxAt]`, used for canvas rendering.
  drawFrom: number;
  drawTo: number;
  prompt: string;
  detail: string;
}

export interface TimelineAgentLink {
  sessionKey: string;
  machineId: string;
  machineName: string;
  sessionId: string;
  agent: string;
  name: string;
  status: string;
  asking: boolean;
  working: boolean;
  doing: string | null;
  questionText: string | null;
  spans: AgentActivitySpan[];
}

export interface TimelineRow {
  id: string;
  kind: "pr" | "run" | "session";
  group: TimelineGroupId;
  project: string;
  projectId: string | null;
  projectColor: string;
  refLabel: string;
  title: string;
  branch: string | null;
  url: string | null;
  prNumber: number | null;
  runId: number | null;
  runHost: string | null;
  statusText: string;
  statusTone: StatusTone;
  statusSub: string;
  progressPct: number | null;
  needYou: boolean;
  openedAt: number;
  deployedAt: number | null;
  segments: TimelineSegment[];
  callout: { at: number; text: string; tone: StatusTone } | null;
  agent: TimelineAgentLink | null;
  agentHint: string;
}

export interface TimelineGroup {
  id: TimelineGroupId;
  title: string;
  summary: string;
  tone: StatusTone;
  compact: boolean;
  needYou: boolean;
  rows: TimelineRow[];
}

export interface TimelineSummary {
  needYou: number;
  asking: number;
  failingNoAgent: number;
  inReview: number;
  ready: number;
  nextLiveMs: number | null;
  landedCount: number;
  lastLandedAt: number | null;
  distribution: { ready: number; running: number; shipping: number; failing: number; working: number };
  topBottleneck: string | null;
}

export interface TimelineTick {
  at: number;
  x: number;
  label: string;
}

export interface TimelinePin {
  id: string;
  at: number;
  x: number;
  label: string;
}

export interface TimelineModel {
  now: number;
  minAt: number;
  maxAt: number;
  pxPerMin: number;
  canvasWidth: number;
  nowX: number;
  ticks: TimelineTick[];
  pins: TimelinePin[];
  summary: TimelineSummary;
  groups: TimelineGroup[];
  allRowCount: number;
  /// Every project present before filtering, so the project picker stays complete.
  allProjectNames: string[];
}

export interface TimelineInput {
  now: number;
  projects: readonly TimelineProject[];
  prs: readonly TimelinePr[];
  runs: readonly TimelineRun[];
  sessions: readonly TimelineSession[];
  filter: TimelineFilter;
  pxPerMin: number;
}

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DEFAULT_PAST_MS = 3 * HOUR_MS;
const MAX_PAST_MS = 12 * HOUR_MS;
const RECENT_SESSION_MS = 4 * HOUR_MS;
const RECENT_SHIPPED_MS = 6 * HOUR_MS;
const DEFAULT_FUTURE_MS = 45 * MIN_MS;
const COMPACT_FUTURE_MS = 25 * MIN_MS;
const DEFAULT_ETA_MS = 10 * MIN_MS;
const ACTIVE_STATUSES = new Set(["working", "running", "starting", "asking"]);
const DEFAULT_BRANCHES = new Set(["main", "master"]);

const GROUP_ORDER: readonly TimelineGroupId[] = [
  "shipping",
  "failing",
  "review",
  "ready",
  "running",
  "working",
  "drafts",
  "shipped",
];

const GROUP_META: Record<TimelineGroupId, { title: string; tone: StatusTone; compact: boolean }> = {
  shipping: { title: "Shipping", tone: "ship", compact: false },
  failing: { title: "Failing", tone: "err", compact: false },
  review: { title: "In review", tone: "warn", compact: false },
  ready: { title: "Ready to merge", tone: "ok", compact: false },
  running: { title: "Checks running", tone: "muted", compact: false },
  working: { title: "Agents working", tone: "ok", compact: false },
  drafts: { title: "Drafts", tone: "muted", compact: false },
  shipped: { title: "Shipped", tone: "ship", compact: true },
};

export const ZOOM_MIN = 2;
export const ZOOM_MAX = 12;
export const ZOOM_DEFAULT = 5;

export function isRunningState(state: string): boolean {
  return state === "running" || state === "queued" || state === "waiting";
}

export function isSessionActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function isMergeQueueBranch(branch: string): boolean {
  return branch.startsWith("gh-readonly-queue/");
}

function validTs(ts: number | null | undefined, fallback: number): number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? ts : fallback;
}

/// Short duration like `45s`, `12m`, or `1h 24m`.
export function formatDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped < MIN_MS) return `${Math.max(1, Math.round(clamped / 1000))}s`;
  const mins = Math.round(clamped / MIN_MS);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}

/// Wall clock label `HH:MM` (24-hour local time).
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizePath(path: string): string {
  return path.replace(/\/+$/, "");
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/// Computes rolling median duration per `(project, workflow)` from completed passed runs.
export function workflowMedians(runs: readonly TimelineRun[]): Map<string, number> {
  const buckets = new Map<string, number[]>();
  for (const run of runs) {
    if (run.state !== "passed" || run.startedAt === null || run.finishedAt === null) continue;
    if (run.startedAt <= 0 || run.finishedAt <= 0) continue;
    const dur = run.finishedAt - run.startedAt;
    if (dur < 5_000 || dur > 4 * HOUR_MS) continue;
    const key = `${run.project}\n${run.workflow}`;
    const list = buckets.get(key) ?? [];
    if (list.length < 10) list.push(dur);
    buckets.set(key, list);
  }
  const out = new Map<string, number>();
  for (const [key, values] of buckets) {
    const med = median(values);
    if (med !== null) out.set(key, med);
  }
  return out;
}

/// Remaining ETA in ms for a running workflow, using workflow history or progress ratio.
export function estimateRemainingMs(run: TimelineRun, medians: Map<string, number>, now: number): number {
  const elapsed = run.startedAt && run.startedAt > 0 ? Math.max(0, now - run.startedAt) : 0;
  const med = medians.get(`${run.project}\n${run.workflow}`);
  if (med !== undefined) {
    return Math.max(MIN_MS, med - elapsed);
  }
  if (run.progress && run.progress.jobs > 0 && run.progress.jobsDone > 0 && elapsed > 0) {
    const projectedTotal = (elapsed * run.progress.jobs) / run.progress.jobsDone;
    return Math.max(MIN_MS, Math.min(2 * HOUR_MS, projectedTotal - elapsed));
  }
  return Math.max(MIN_MS, DEFAULT_ETA_MS - Math.min(elapsed, DEFAULT_ETA_MS - MIN_MS));
}

function matchSessionProject(session: TimelineSession, projects: readonly TimelineProject[]): TimelineProject | null {
  if (session.repo) {
    const lower = session.repo.toLowerCase();
    const byRepo = projects.find(p => (p.repo ?? p.name).toLowerCase() === lower || p.name.toLowerCase() === lower);
    if (byRepo) return byRepo;
  }
  const cwd = normalizePath(session.cwd);
  const main = session.mainFolder ? normalizePath(session.mainFolder) : null;
  for (const project of projects) {
    for (const f of project.folders) {
      if (f.machine_id !== session.machineId) continue;
      const root = normalizePath(f.folder);
      if (cwd === root || cwd.startsWith(`${root}/`) || (main !== null && main === root)) {
        return project;
      }
    }
  }
  return null;
}

function sessionPriority(a: TimelineSession, b: TimelineSession): number {
  const rank = (s: TimelineSession) => (s.asking ? 3 : isSessionActive(s.status) ? 2 : 1);
  return rank(b) - rank(a) || b.lastActivity - a.lastActivity;
}

function buildAgentLink(session: TimelineSession, now: number): TimelineAgentLink {
  const working = isSessionActive(session.status);
  const lastActivity = validTs(session.lastActivity, now);
  const end = working ? now : lastActivity;
  const rawStart = validTs(session.startedAt, end - MIN_MS);
  const start = Math.min(rawStart, end - MIN_MS);
  const prompt = session.asking && session.questionText
    ? session.questionText
    : session.doing ?? session.title ?? `${session.agent} session`;
  const detail = session.asking
    ? "Waiting for your answer"
    : working
      ? session.doing ?? "Working"
      : `Last active ${formatClock(lastActivity)}`;

  const spans: AgentActivitySpan[] = [{
    id: `${session.key}:span`,
    kind: session.asking ? "asking" : "work",
    live: working && !session.asking,
    from: start,
    to: end,
    drawFrom: start,
    drawTo: end,
    prompt,
    detail,
  }];

  return {
    sessionKey: session.key,
    machineId: session.machineId,
    machineName: session.machineName,
    sessionId: session.id,
    agent: session.agent,
    name: session.title || session.branch || session.agent,
    status: session.status,
    asking: session.asking,
    working,
    doing: session.doing,
    questionText: session.questionText,
    spans,
  };
}

function progressPercent(progress: TimelineRunProgress | null): number | null {
  if (!progress || progress.jobs <= 0) return null;
  return Math.max(6, Math.min(98, Math.round((progress.jobsDone / progress.jobs) * 100)));
}

function projectColorOf(project: string, map: Map<string, TimelineProject>): string {
  return map.get(project)?.color ?? "var(--accent)";
}

function segmentKindForRun(run: TimelineRun, isDeploy: boolean): SegmentKind {
  if (isMergeQueueBranch(run.branch)) return run.state === "failed" ? "ci-fail" : "queue";
  if (isDeploy && (isRunningState(run.state) || run.state === "passed")) return "deploy";
  if (run.state === "failed") return "ci-fail";
  if (isRunningState(run.state)) return "ci-run";
  return "ci-pass";
}

function segmentLabelForRun(run: TimelineRun, durMs: number, isDeploy: boolean): string {
  const dur = formatDuration(durMs);
  if (isMergeQueueBranch(run.branch)) {
    return run.state === "failed" ? `ejected ${dur}` : `Queue ${dur}`;
  }
  if (isDeploy) return isRunningState(run.state) ? `${run.workflow} ${dur}` : `live ${dur}`;
  if (run.state === "failed") return `${run.workflow} ${dur}`;
  if (isRunningState(run.state)) return `Checks ${dur}`;
  return `passed ${dur}`;
}

function runSortKey(run: TimelineRun, now: number): number {
  if (run.startedAt && run.startedAt > 0) return run.startedAt;
  if (isRunningState(run.state)) return now;
  return run.finishedAt && run.finishedAt > 0 ? run.finishedAt : 0;
}

function buildPrRow(
  pr: TimelinePr,
  matchedRuns: TimelineRun[],
  linkedSession: TimelineSession | null,
  hasOtherProjectAgent: boolean,
  medians: Map<string, number>,
  projectMap: Map<string, TimelineProject>,
  now: number,
  showEtas: boolean,
): TimelineRow {
  const openedAt = validTs(pr.openedAt, validTs(pr.updatedAt, now - MIN_MS));
  const sortedRuns = [...matchedRuns].sort((a, b) => runSortKey(a, now) - runSortKey(b, now));
  const latestRun = sortedRuns.at(-1) ?? null;
  const activeRun = [...sortedRuns].reverse().find(r => isRunningState(r.state)) ?? null;
  const latestFailed = [...sortedRuns].reverse().find(r => r.state === "failed") ?? null;
  const isQueue = activeRun ? isMergeQueueBranch(activeRun.branch) : false;
  const checksFailed = (!activeRun && (pr.checksFailing || latestRun?.state === "failed"));
  const agent = linkedSession ? buildAgentLink(linkedSession, now) : null;
  const hasKnownChecks = pr.hasStatusMetadata || sortedRuns.length > 0;

  let group: TimelineGroupId;
  if (isQueue) group = "shipping";
  else if (checksFailed || agent?.asking) group = "failing";
  else if (activeRun) group = "running";
  else if (pr.draft) group = "drafts";
  else if (pr.reviewRequested || pr.review === "changes_requested") group = "review";
  else group = "ready";

  const segments: TimelineSegment[] = [];
  let cursor = openedAt;

  for (const run of sortedRuns) {
    const running = isRunningState(run.state);
    const start = run.startedAt && run.startedAt > 0
      ? run.startedAt
      : running
        ? now - MIN_MS
        : run.finishedAt && run.finishedAt > 0
          ? run.finishedAt - MIN_MS
          : null;
    if (start === null) continue;
    const rawEnd = run.finishedAt && run.finishedAt > 0 ? run.finishedAt : now;
    if (rawEnd < start) continue;
    const drawEnd = Math.max(start + MIN_MS, rawEnd);
    const kind = segmentKindForRun(run, false);
    const dur = Math.max(1_000, rawEnd - start);
    segments.push({
      id: `run:${run.key}`,
      kind,
      from: start,
      to: rawEnd,
      drawFrom: start,
      drawTo: drawEnd,
      label: segmentLabelForRun(run, dur, false),
      title: run.workflow,
      desc: run.progress
        ? `${run.progress.job} (${run.progress.jobsDone}/${run.progress.jobs} jobs)`
        : `${run.workflow} on ${run.branch || pr.repo}`,
      stateLabel: run.state,
      runId: run.id,
      runHost: run.host,
      clampedLeft: false,
      clampedRight: false,
    });
    cursor = Math.max(cursor, drawEnd);
  }

  // Fill post-run waiting window up to `now` when checks are not currently running
  if (!activeRun && now - cursor >= MIN_MS) {
    const waitMs = now - cursor;
    const waitKind: SegmentKind =
      group === "review" ? "review"
        : group === "ready" && hasKnownChecks ? "ready"
          : "idle";
    const waitLabel =
      group === "review" ? `In review ${formatDuration(waitMs)}`
        : group === "ready" && hasKnownChecks ? `Ready ${formatDuration(waitMs)}`
          : "";
    const waitDesc =
      group === "review" ? "Waiting on review or requested changes."
        : group === "ready" && hasKnownChecks ? "Checks green and ready to merge."
          : checksFailed ? "Checks failed; waiting for a fix."
            : "Open pull request; no check runs recorded yet.";

    segments.push({
      id: `wait:${pr.key}`,
      kind: waitKind,
      from: cursor,
      to: now,
      drawFrom: cursor,
      drawTo: now,
      label: waitLabel,
      title: group === "review" ? "In review" : group === "ready" && hasKnownChecks ? "Ready to merge" : "Waiting",
      desc: waitDesc,
      stateLabel: group,
      runId: latestRun?.id ?? null,
      runHost: latestRun?.host ?? null,
      clampedLeft: false,
      clampedRight: false,
    });
  }

  // Projected future ETA segment when a run is in flight
  let etaEnd: number | null = null;
  if (activeRun && showEtas) {
    const remaining = estimateRemainingMs(activeRun, medians, now);
    etaEnd = now + remaining;
    segments.push({
      id: `eta:${activeRun.key}`,
      kind: isQueue ? "eta" : "eta-ci",
      from: now,
      to: etaEnd,
      drawFrom: now,
      drawTo: etaEnd,
      label: `+${formatDuration(remaining)}`,
      title: `${activeRun.workflow} ETA`,
      desc: "Estimated remaining duration from recent completed runs.",
      stateLabel: "estimated",
      runId: activeRun.id,
      runHost: activeRun.host,
      clampedLeft: false,
      clampedRight: false,
    });
  }

  // Status text + callout
  let statusText = "open";
  let statusTone: StatusTone = "muted";
  let statusSub = "";
  let needYou = false;
  let callout: TimelineRow["callout"] = null;

  if (agent?.asking) {
    statusText = "Asks you";
    statusTone = "warn";
    statusSub = agent.machineName;
    needYou = true;
    callout = { at: now, text: "agent asking", tone: "warn" };
  } else if (group === "shipping" && activeRun) {
    const rem = estimateRemainingMs(activeRun, medians, now);
    statusText = "In queue";
    statusTone = "queue";
    statusSub = activeRun.progress
      ? `${activeRun.progress.jobsDone}/${activeRun.progress.jobs} jobs`
      : formatDuration(now - validTs(activeRun.startedAt, now));
    callout = { at: etaEnd ?? now, text: `merges in ${formatDuration(rem)}`, tone: "ship" };
  } else if (group === "failing") {
    const failName = latestFailed?.workflow ?? "checks failed";
    statusText = failName;
    statusTone = "err";
    statusSub = agent?.working ? `${agent.agent} fixing` : hasOtherProjectAgent ? "agent on another branch" : "no agent on it";
    needYou = !agent?.working;
    callout = { at: now, text: `${failName} needs a fix`, tone: "err" };
  } else if (group === "review") {
    statusText = pr.review === "changes_requested" ? "Changes asked" : "Needs review";
    statusTone = "warn";
    statusSub = pr.reviewRequested ? "review requested" : "open feedback";
    needYou = true;
    callout = { at: now, text: pr.review === "changes_requested" ? "address feedback" : "review PR", tone: "warn" };
  } else if (group === "ready") {
    const waitMs = Math.max(MIN_MS, now - cursor);
    if (hasKnownChecks) {
      statusText = `ready ${formatDuration(waitMs)}`;
      statusTone = "ok";
      statusSub = pr.review === "approved" ? "approved" : "checks green";
      needYou = pr.authored || pr.review === "approved";
      callout = { at: now, text: "ready to merge", tone: "ok" };
    } else {
      statusText = `open ${formatDuration(waitMs)}`;
      statusTone = "muted";
      statusSub = "no checks yet";
      needYou = false;
      callout = { at: now, text: "open", tone: "muted" };
    }
  } else if (group === "running" && activeRun) {
    const rem = estimateRemainingMs(activeRun, medians, now);
    statusText = activeRun.startedAt && activeRun.startedAt > 0
      ? `running ${formatDuration(now - activeRun.startedAt)}`
      : "queued";
    statusTone = "muted";
    statusSub = activeRun.progress ? `${activeRun.progress.jobsDone}/${activeRun.progress.jobs} jobs` : activeRun.workflow;
    callout = { at: etaEnd ?? now, text: `done in ${formatDuration(rem)}`, tone: "muted" };
  } else {
    statusText = "draft";
    statusTone = "muted";
    statusSub = latestRun?.state === "passed" ? "checks green" : "work in progress";
    callout = { at: now, text: latestRun?.state === "passed" ? "mark ready" : "draft", tone: "muted" };
  }

  const agentHint = agent
    ? `${agent.name} · ${agent.machineName}`
    : hasOtherProjectAgent ? "agent on another branch" : "no agent on it";

  return {
    id: `pr:${pr.key}`,
    kind: "pr",
    group,
    project: pr.project,
    projectId: pr.projectId,
    projectColor: projectColorOf(pr.project, projectMap),
    refLabel: `#${pr.number}`,
    title: pr.title,
    branch: pr.branch ?? latestRun?.branch ?? null,
    url: pr.url,
    prNumber: pr.number,
    runId: (activeRun ?? latestFailed ?? latestRun)?.id ?? null,
    runHost: (activeRun ?? latestFailed ?? latestRun)?.host ?? null,
    statusText,
    statusTone,
    statusSub,
    progressPct: activeRun ? progressPercent(activeRun.progress) : null,
    needYou,
    openedAt,
    deployedAt: null,
    segments,
    callout,
    agent,
    agentHint,
  };
}

function buildMainRunRow(
  run: TimelineRun,
  medians: Map<string, number>,
  projectMap: Map<string, TimelineProject>,
  now: number,
  showEtas: boolean,
): TimelineRow | null {
  const going = isRunningState(run.state);
  const start = run.startedAt && run.startedAt > 0
    ? run.startedAt
    : going
      ? now - MIN_MS
      : null;
  if (start === null) return null;
  const end = run.finishedAt && run.finishedAt > 0 ? run.finishedAt : now;
  if (end < start) return null;
  if (!going && now - end > RECENT_SHIPPED_MS) return null;

  const group: TimelineGroupId = going ? "shipping" : run.state === "failed" ? "failing" : "shipped";
  const dur = Math.max(1_000, end - start);
  const drawEnd = Math.max(start + MIN_MS, end);
  const segments: TimelineSegment[] = [{
    id: `run:${run.key}`,
    kind: segmentKindForRun(run, true),
    from: start,
    to: end,
    drawFrom: start,
    drawTo: drawEnd,
    label: segmentLabelForRun(run, dur, true),
    title: run.workflow,
    desc: `${run.workflow} on ${run.branch}`,
    stateLabel: run.state,
    runId: run.id,
    runHost: run.host,
    clampedLeft: false,
    clampedRight: false,
  }];

  let etaEnd: number | null = null;
  let callout: TimelineRow["callout"] = null;
  if (going) {
    const rem = estimateRemainingMs(run, medians, now);
    if (showEtas) {
      etaEnd = now + rem;
      segments.push({
        id: `eta:${run.key}`,
        kind: "eta",
        from: now,
        to: etaEnd,
        drawFrom: now,
        drawTo: etaEnd,
        label: `+${formatDuration(rem)}`,
        title: `${run.workflow} ETA`,
        desc: "Estimated remaining build/deploy duration.",
        stateLabel: "estimated",
        runId: run.id,
        runHost: run.host,
        clampedLeft: false,
        clampedRight: false,
      });
    }
    callout = { at: etaEnd ?? now, text: `live in ${formatDuration(rem)}`, tone: "ship" };
  } else if (run.state === "failed") {
    callout = { at: now, text: `${run.workflow} failed on ${run.branch}`, tone: "err" };
  } else {
    callout = { at: drawEnd, text: `landed in ${formatDuration(dur)}`, tone: "muted" };
  }

  return {
    id: `run:${run.key}`,
    kind: "run",
    group,
    project: run.project,
    projectId: run.projectId,
    projectColor: projectColorOf(run.project, projectMap),
    refLabel: run.branch,
    title: run.title || run.workflow,
    branch: run.branch,
    url: run.url,
    prNumber: null,
    runId: run.id,
    runHost: run.host,
    statusText: going ? "Shipping" : run.state === "failed" ? run.workflow : formatClock(end),
    statusTone: going ? "ship" : run.state === "failed" ? "err" : "ship",
    statusSub: going ? (run.progress ? `${run.progress.jobsDone}/${run.progress.jobs} jobs` : run.workflow) : run.state === "failed" ? `failed on ${run.branch}` : "",
    progressPct: going ? progressPercent(run.progress) : null,
    needYou: run.state === "failed",
    openedAt: start,
    deployedAt: going || run.state === "failed" ? null : end,
    segments,
    callout,
    agent: null,
    agentHint: run.workflow,
  };
}

function buildSessionRow(
  session: TimelineSession,
  project: TimelineProject | null,
  now: number,
): TimelineRow | null {
  const active = isSessionActive(session.status);
  const lastActivity = validTs(session.lastActivity, now);
  if (!active && now - lastActivity > RECENT_SESSION_MS) return null;
  const agent = buildAgentLink(session, now);
  const end = active ? now : lastActivity;
  const start = Math.min(validTs(session.startedAt, end - MIN_MS), end - MIN_MS);
  const group: TimelineGroupId = session.asking ? "failing" : "working";

  const segments: TimelineSegment[] = [{
    id: `sess:${session.key}`,
    kind: "idle",
    from: start,
    to: end,
    drawFrom: start,
    drawTo: end,
    label: "no PR yet",
    title: session.branch ? `Branch ${session.branch}` : "Local session",
    desc: session.asking ? (session.questionText ?? "Waiting for your answer.") : (session.doing ?? "Agent session active without an open PR."),
    stateLabel: session.status,
    runId: null,
    runHost: null,
    clampedLeft: false,
    clampedRight: false,
  }];

  return {
    id: `session:${session.key}`,
    kind: "session",
    group,
    project: project?.name ?? session.repo ?? "Other",
    projectId: project?.id ?? null,
    projectColor: project?.color ?? "var(--muted)",
    refLabel: session.branch ?? "local",
    title: session.title || session.branch || `${session.agent} on ${session.machineName}`,
    branch: session.branch,
    url: null,
    prNumber: null,
    runId: null,
    runHost: null,
    statusText: session.asking ? "Asks you" : active ? "Working" : "Idle",
    statusTone: session.asking ? "warn" : active ? "ok" : "muted",
    statusSub: `${session.agent} · ${session.machineName}`,
    progressPct: null,
    needYou: session.asking,
    openedAt: start,
    deployedAt: null,
    segments,
    callout: {
      at: end,
      text: session.asking ? "agent asking" : active ? "agent working" : `idle ${formatDuration(now - lastActivity)}`,
      tone: session.asking ? "warn" : active ? "ok" : "muted",
    },
    agent,
    agentHint: `${agent.name} · ${agent.machineName}`,
  };
}

function groupSummary(id: TimelineGroupId, rows: readonly TimelineRow[], now: number): string {
  if (!rows.length) return "";
  switch (id) {
    case "shipping": {
      const etas = rows
        .flatMap(r => r.segments.filter(s => s.kind === "eta" || s.kind === "eta-ci").map(s => s.to - now))
        .filter(ms => ms > 0);
      if (etas.length) return `all live in ${formatDuration(Math.max(...etas))}`;
      return `${rows.length} in flight`;
    }
    case "failing": {
      const asking = rows.filter(r => r.agent?.asking).length;
      const noAgent = rows.filter(r => !r.agent?.working && !r.agent?.asking).length;
      return [asking ? `${asking} asking` : "", noAgent ? `${noAgent} nobody fixing` : ""].filter(Boolean).join(" · ") || `${rows.length} failing`;
    }
    case "review": return `${rows.length} waiting on review`;
    case "ready": {
      const oldest = Math.min(...rows.map(r => r.segments.at(-1)?.from ?? r.openedAt));
      return `longest ready ${formatDuration(Math.max(MIN_MS, now - oldest))}`;
    }
    case "running": {
      const etas = rows
        .flatMap(r => r.segments.filter(s => s.kind === "eta-ci" || s.kind === "eta").map(s => s.to - now))
        .filter(ms => ms > 0);
      return etas.length ? `done in ${formatDuration(Math.max(...etas))}` : `${rows.length} running`;
    }
    case "working": {
      const live = rows.filter(r => r.agent?.working).length;
      return live ? `${live} live · no PR yet` : `${rows.length} recent`;
    }
    case "drafts": return `${rows.length} draft`;
    case "shipped": {
      const latest = Math.max(...rows.map(r => r.deployedAt ?? 0));
      return latest > 0 ? `last ${formatClock(latest)}` : `${rows.length} landed`;
    }
  }
}

export function buildTimeline(input: TimelineInput): TimelineModel {
  const { now, projects, prs, runs, filter } = input;
  const pxPerMin = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, input.pxPerMin));
  const projectMap = new Map(projects.map(p => [p.name, p]));
  const medians = workflowMedians(runs);

  // Order sessions so live asking/working sessions always win branch matching over older idle ones
  const orderedSessions = [...input.sessions].sort(sessionPriority);

  const sessionProject = new Map<string, TimelineProject | null>();
  const projectActiveSessions = new Map<string, TimelineSession[]>();
  for (const s of orderedSessions) {
    const p = matchSessionProject(s, projects);
    sessionProject.set(s.key, p);
    if (p && isSessionActive(s.status)) {
      const list = projectActiveSessions.get(p.name) ?? [];
      list.push(s);
      projectActiveSessions.set(p.name, list);
    }
  }

  // Group runs by PR number (deduped) and keep default-branch push runs separate
  const runsByPr = new Map<string, TimelineRun[]>();
  const seenPrRun = new Set<string>();
  const usedRunKeys = new Set<string>();
  const prBranches = new Map<string, string>();

  for (const pr of prs) {
    if (pr.branch) prBranches.set(pr.key, pr.branch);
  }

  const addPrRun = (prKey: string, run: TimelineRun) => {
    const pair = `${prKey}\n${run.key}`;
    if (seenPrRun.has(pair)) return;
    seenPrRun.add(pair);
    const list = runsByPr.get(prKey) ?? [];
    list.push(run);
    runsByPr.set(prKey, list);
    usedRunKeys.add(run.key);
  };

  for (const run of runs) {
    for (const num of new Set(run.pullRequests)) {
      const pr = prs.find(p => p.project === run.project && p.number === num);
      if (pr) {
        addPrRun(pr.key, run);
        if (!prBranches.has(pr.key) && run.branch && !DEFAULT_BRANCHES.has(run.branch) && !isMergeQueueBranch(run.branch)) {
          prBranches.set(pr.key, run.branch);
        }
      }
    }
  }

  // Fallback branch match for runs whose host omitted `pull_requests`
  for (const run of runs) {
    if (usedRunKeys.has(run.key) || !run.branch || DEFAULT_BRANCHES.has(run.branch)) continue;
    const pr = prs.find(p => p.project === run.project && prBranches.get(p.key) === run.branch);
    if (pr) addPrRun(pr.key, run);
  }

  const matchedSessionKeys = new Set<string>();
  const allRows: TimelineRow[] = [];

  for (const pr of prs) {
    const branch = prBranches.get(pr.key) ?? null;
    // Match linked session: explicit PR URL first, then same project + branch; never reuse a matched session
    let linked = orderedSessions.find(s => !matchedSessionKeys.has(s.key) && s.linkedPrUrl === pr.url) ?? null;
    if (!linked && branch) {
      linked = orderedSessions.find(s => {
        if (matchedSessionKeys.has(s.key)) return false;
        const sp = sessionProject.get(s.key);
        return sp?.name === pr.project && s.branch === branch;
      }) ?? null;
    }
    if (linked) matchedSessionKeys.add(linked.key);

    const hasOtherAgent = (projectActiveSessions.get(pr.project) ?? []).some(s => s.key !== linked?.key);
    allRows.push(buildPrRow(
      { ...pr, branch },
      runsByPr.get(pr.key) ?? [],
      linked,
      hasOtherAgent,
      medians,
      projectMap,
      now,
      filter.showEtas,
    ));
  }

  // Default-branch push / release runs -> Shipping or Shipped
  for (const run of runs) {
    if (usedRunKeys.has(run.key)) continue;
    if (!DEFAULT_BRANCHES.has(run.branch)) continue;
    if (run.event !== "push" && run.event !== "release" && run.event !== "workflow_dispatch") continue;
    const row = buildMainRunRow(run, medians, projectMap, now, filter.showEtas);
    if (row) allRows.push(row);
  }

  // Standalone sessions not attached to an open PR
  for (const s of orderedSessions) {
    if (matchedSessionKeys.has(s.key)) continue;
    const row = buildSessionRow(s, sessionProject.get(s.key) ?? null, now);
    if (row) allRows.push(row);
  }

  const allProjectNames = [...new Set([
    ...projects.map(p => p.name),
    ...allRows.map(r => r.project),
  ])].sort((a, b) => a.localeCompare(b));

  // Compute summary over project-filtered (but not onlyNeedYou-filtered) rows so the top strip stays stable
  const projectScoped = filter.project
    ? allRows.filter(r => r.project === filter.project)
    : allRows;

  const asking = projectScoped.filter(r => r.agent?.asking).length;
  const failingNoAgent = projectScoped.filter(r => r.group === "failing" && !r.agent?.asking && !r.agent?.working).length;
  const inReview = projectScoped.filter(r => r.group === "review").length;
  const ready = projectScoped.filter(r => r.group === "ready" && r.needYou).length;
  const needYou = projectScoped.filter(r => r.needYou).length;

  const shippingEtas = projectScoped
    .filter(r => r.group === "shipping")
    .flatMap(r => r.segments.filter(s => s.kind === "eta" || s.kind === "eta-ci").map(s => s.to - now))
    .filter(ms => ms > 0);
  const nextLiveMs = shippingEtas.length ? Math.min(...shippingEtas) : null;

  const shippedRows = projectScoped.filter(r => r.group === "shipped");
  const lastLandedAt = shippedRows.length
    ? Math.max(...shippedRows.map(r => r.deployedAt ?? 0)) || null
    : null;

  const activeCount = projectScoped.filter(r => r.group !== "shipped").length;
  const pct = (n: number) => activeCount ? Math.round((n / activeCount) * 100) : 0;
  const distribution = {
    ready: pct(projectScoped.filter(r => r.group === "ready").length),
    running: pct(projectScoped.filter(r => r.group === "running").length),
    shipping: pct(projectScoped.filter(r => r.group === "shipping").length),
    failing: pct(projectScoped.filter(r => r.group === "failing").length),
    working: pct(projectScoped.filter(r => r.group === "working").length),
  };

  const bottlenecks: [number, string][] = [
    [distribution.failing, `${distribution.failing}% failing`],
    [distribution.ready, `${distribution.ready}% ready to merge`],
    [distribution.running, `${distribution.running}% running checks`],
    [distribution.working, `${distribution.working}% agents working`],
  ];
  bottlenecks.sort((a, b) => b[0] - a[0]);
  const topBottleneck = bottlenecks[0][0] > 0 ? bottlenecks[0][1] : null;

  // Apply visibility filters
  const visible = projectScoped.filter(row => {
    if (row.group === "shipped" && !filter.showShipped) return false;
    if (filter.onlyNeedYou && !row.needYou) return false;
    return true;
  });

  // Determine time axis bounds
  let earliest = now - DEFAULT_PAST_MS;
  let latest = now + (filter.showEtas ? DEFAULT_FUTURE_MS : COMPACT_FUTURE_MS);
  for (const row of visible) {
    for (const seg of row.segments) {
      if (seg.drawFrom < earliest) earliest = seg.drawFrom;
      if (seg.drawTo > latest) latest = seg.drawTo + 15 * MIN_MS;
    }
    if (row.agent && filter.showAgents) {
      for (const sp of row.agent.spans) {
        if (sp.drawFrom < earliest) earliest = sp.drawFrom;
      }
    }
  }
  const minAt = Math.max(now - MAX_PAST_MS, earliest - 10 * MIN_MS);
  const maxAt = Math.min(now + 2 * HOUR_MS, latest);

  // Clamp draw coordinates to [minAt, maxAt] while keeping real `from`/`to` intact for tooltips and summaries
  for (const row of visible) {
    row.segments = row.segments
      .filter(s => s.drawTo > minAt && s.drawFrom < maxAt)
      .map(s => {
        const clampedLeft = s.drawFrom < minAt;
        const clampedRight = s.drawTo > maxAt;
        return {
          ...s,
          drawFrom: clampedLeft ? minAt : s.drawFrom,
          drawTo: clampedRight ? maxAt : s.drawTo,
          clampedLeft,
          clampedRight,
        };
      });
    if (row.agent) {
      row.agent.spans = row.agent.spans
        .filter(sp => sp.drawTo > minAt && sp.drawFrom < maxAt)
        .map(sp => ({
          ...sp,
          drawFrom: sp.drawFrom < minAt ? minAt : sp.drawFrom,
          drawTo: sp.drawTo > maxAt ? maxAt : sp.drawTo,
        }));
    }
    if (row.callout) {
      row.callout = { ...row.callout, at: Math.max(minAt, Math.min(maxAt, row.callout.at)) };
    }
  }

  // Group and sort rows inside each group
  const groups: TimelineGroup[] = [];
  for (const gid of GROUP_ORDER) {
    const groupRows = visible
      .filter(r => r.group === gid)
      .sort((a, b) => Number(b.needYou) - Number(a.needYou) || b.openedAt - a.openedAt);
    if (!groupRows.length) continue;
    const meta = GROUP_META[gid];
    groups.push({
      id: gid,
      title: meta.title,
      summary: groupSummary(gid, groupRows, now),
      tone: meta.tone,
      compact: meta.compact,
      needYou: groupRows.some(r => r.needYou),
      rows: groupRows,
    });
  }

  const xOf = (at: number) => Math.round(((at - minAt) / MIN_MS) * pxPerMin);
  const canvasWidth = Math.max(640, xOf(maxAt));
  const nowX = xOf(now);

  // Ruler ticks
  const stepMin = pxPerMin >= 7 ? 10 : pxPerMin >= 4 ? 15 : pxPerMin >= 2.5 ? 30 : 60;
  const stepMs = stepMin * MIN_MS;
  const firstTick = Math.ceil(minAt / stepMs) * stepMs;
  const ticks: TimelineTick[] = [];
  for (let t = firstTick; t <= maxAt; t += stepMs) {
    ticks.push({ at: t, x: xOf(t), label: formatClock(t) });
  }

  // Deploy pins on the ruler from shipped rows (unique id per run)
  const pins: TimelinePin[] = shippedRows
    .filter(r => r.deployedAt !== null && r.deployedAt >= minAt && r.deployedAt <= maxAt)
    .map(r => ({
      id: r.id,
      at: r.deployedAt!,
      x: xOf(r.deployedAt!),
      label: `${r.project} landed at ${formatClock(r.deployedAt!)}`,
    }));

  return {
    now,
    minAt,
    maxAt,
    pxPerMin,
    canvasWidth,
    nowX,
    ticks,
    pins,
    summary: {
      needYou,
      asking,
      failingNoAgent,
      inReview,
      ready,
      nextLiveMs,
      landedCount: shippedRows.length,
      lastLandedAt,
      distribution,
      topBottleneck,
    },
    groups,
    allRowCount: projectScoped.length,
    allProjectNames,
  };
}

/// Converts a timestamp into a pixel coordinate on the timeline canvas.
export function xAt(model: Pick<TimelineModel, "minAt" | "pxPerMin">, at: number): number {
  return Math.round(((at - model.minAt) / MIN_MS) * model.pxPerMin);
}
