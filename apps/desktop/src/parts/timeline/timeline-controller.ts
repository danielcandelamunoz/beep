// Live controller and store for the Timeline screen: combines imported projects,
// open pull requests, CI workflow runs, and live agent sessions across machines.
import { createStore } from "zustand";
import {
  buildTimeline,
  ZOOM_DEFAULT,
  ZOOM_MAX,
  ZOOM_MIN,
  type TimelineFilter,
  type TimelineGroupId,
  type TimelineModel,
  type TimelinePr,
  type TimelineProject,
  type TimelineRow,
  type TimelineRun,
  type TimelineSession,
} from "../../stores/timeline/timeline-state.ts";
import { homeDataChanged, listsChanged, pages, state } from "../../stores/center/state.ts";
import { projectRows } from "../../stores/project/projectrows.ts";
import { localProjectId } from "../../stores/project/localid.ts";
import { prSession } from "../../stores/project/pr-session.ts";
import { ensureSessions, sessions, sessionsRead } from "../../stores/agents/sessions.ts";
import type { AgentSession } from "../../stores/agents/agents-state.ts";
import { sessionVisible } from "../../stores/agents/closing.ts";
import { onPlaces, placeOf } from "../../stores/agents/place.ts";
import { placeRepo } from "../../stores/agents/place-state.ts";
import { projectStart } from "../../stores/center/openitems-state.ts";
import { PROJECT_COLORS } from "../../ui/icons.tsx";
import { invoke, openUrl } from "../../ui/tauri.ts";
import { reason } from "../../ui/format.ts";
import { currentLocation, go } from "../center/nav.ts";
import { ensureHome } from "../center/refresh.ts";
import { refreshGit } from "../center/openitems.ts";
import { fixRun } from "../project/composer.tsx";
import type { RunDetail, RunRow, RunsRow } from "../project/runs.tsx";

interface ProjectPrRow {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  mine: boolean;
  created_at: number;
}

interface ProjectListsRow {
  prs: ProjectPrRow[];
  prs_error: string | null;
}

export interface TimelineStoreState {
  filter: TimelineFilter;
  pxPerMin: number;
  collapsed: Partial<Record<TimelineGroupId, boolean>>;
  selectedId: string | null;
  loading: boolean;
  refreshedAt: number | null;
  error: string | null;
  runsByProject: Record<string, RunsRow>;
  listsByProject: Record<string, ProjectListsRow>;
  runDetails: Record<string, RunDetail>;
  detailLoading: Record<string, boolean>;
  detailErrors: Record<string, string>;
  version: number;
}

export const timelineStore = createStore<TimelineStoreState>(() => ({
  filter: {
    project: null,
    onlyNeedYou: false,
    showAgents: true,
    showEtas: true,
    showShipped: true,
  },
  pxPerMin: ZOOM_DEFAULT,
  collapsed: {},
  selectedId: null,
  loading: false,
  refreshedAt: null,
  error: null,
  runsByProject: {},
  listsByProject: {},
  runDetails: {},
  detailLoading: {},
  detailErrors: {},
  version: 0,
}));

function bump() {
  timelineStore.setState(s => ({ version: s.version + 1 }));
}

let wired = false;
/// Set when `loadTimeline` ran before `state.home` was loaded, so the first `homeDataChanged` triggers project reads.
let waitingForHomeProjects = false;

function wireSubscriptions() {
  if (wired) return;
  wired = true;
  const onChange = () => {
    if (currentLocation()?.view !== "timeline") return;
    if (waitingForHomeProjects && projectRows() !== null) {
      waitingForHomeProjects = false;
      void loadTimeline(false);
      return;
    }
    bump();
  };
  homeDataChanged.follow(onChange);
  listsChanged.follow(onChange);
  sessionsRead.add(onChange);
  onPlaces(onChange);
}

const MAX_CONCURRENT_PROJECTS = 4;

async function mapBounded<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      await work(items[idx]);
    }
  });
  await Promise.all(workers);
}

let activeLoad: Promise<void> | null = null;
let loadSeq = 0;

/// Seeds from any kept project pages immediately, then reads fresh PR, CI, and session data.
/// Uses a monotonic sequence number so a newer refresh always supersedes an older in-flight read.
export async function loadTimeline(refresh = false): Promise<void> {
  wireSubscriptions();
  seedFromPageCache();

  if (activeLoad && !refresh) return activeLoad;
  const seq = ++loadSeq;
  if (refresh) {
    timelineStore.setState({ loading: true, error: null, runDetails: {}, detailErrors: {} });
  } else {
    timelineStore.setState({ loading: true, error: null });
  }

  let task: Promise<void> | null = null;
  task = (async () => {
    try {
      ensureHome();
      await Promise.allSettled([
        ensureSessions(),
        refresh || !state.git ? refreshGit() : Promise.resolve(),
      ]);
      if (seq !== loadSeq) return;

      const allProjects = projectRows();
      if (allProjects === null) {
        waitingForHomeProjects = true;
      } else {
        waitingForHomeProjects = false;
      }

      const rows = (allProjects ?? []).filter(p => p.imported);
      const runsUpdate: Record<string, RunsRow> = {};
      const listsUpdate: Record<string, ProjectListsRow> = {};
      let firstError: string | null = null;
      let anySucceeded = false;

      await mapBounded(rows, MAX_CONCURRENT_PROJECTS, async project => {
        const projectId = localProjectId(project.name);
        const [runsRes, listsRes] = await Promise.allSettled([
          invoke<RunsRow>("center_project_runs", { projectId, refresh }),
          invoke<ProjectListsRow | null>("center_project_lists", { projectId, refresh }),
        ]);
        if (seq !== loadSeq) return;
        if (runsRes.status === "fulfilled" && runsRes.value) {
          runsUpdate[project.name] = runsRes.value;
          anySucceeded = true;
        } else if (runsRes.status === "rejected" && !firstError) {
          firstError = reason(runsRes.reason);
        }
        if (listsRes.status === "fulfilled" && listsRes.value) {
          listsUpdate[project.name] = listsRes.value;
          anySucceeded = true;
        } else if (listsRes.status === "rejected" && !firstError) {
          firstError = reason(listsRes.reason);
        }
      });

      if (seq !== loadSeq) return;
      const error = !anySucceeded && (firstError ?? state.gitError ?? state.error);

      timelineStore.setState(s => ({
        runsByProject: { ...s.runsByProject, ...runsUpdate },
        listsByProject: { ...s.listsByProject, ...listsUpdate },
        loading: false,
        error: error || null,
        refreshedAt: Date.now(),
        version: s.version + 1,
      }));

      // On manual refresh, also re-fetch the currently open drawer's run detail
      if (refresh) {
        const cur = timelineStore.getState();
        if (cur.selectedId) {
          const model = deriveTimelineModel(cur);
          const openRow = model.groups.flatMap(g => g.rows).find(r => r.id === cur.selectedId);
          if (openRow && openRow.runId !== null && openRow.projectId) {
            void loadRunDetail(openRow.project, openRow.projectId, openRow.runId, openRow.runHost, true);
          }
        }
      }
    } catch (e) {
      if (seq === loadSeq) timelineStore.setState({ loading: false, error: reason(e) });
    } finally {
      if (activeLoad === task) activeLoad = null;
    }
  })();

  activeLoad = task;
  return task;
}

/// Pulls any cached project runs/lists from the shared PageCache so the Timeline draws at once.
function seedFromPageCache() {
  const rows = (projectRows() ?? []).filter(p => p.imported);
  if (!rows.length) return;
  const cur = timelineStore.getState();
  const nextRuns: Record<string, RunsRow> = {};
  const nextLists: Record<string, ProjectListsRow> = {};
  let changed = false;

  for (const project of rows) {
    const id = localProjectId(project.name);
    if (!cur.runsByProject[project.name]) {
      const kept = pages.get("runs", id) as RunsRow | undefined;
      if (kept && Array.isArray(kept.runs)) {
        nextRuns[project.name] = kept;
        changed = true;
      }
    }
    if (!cur.listsByProject[project.name]) {
      const kept = pages.get("threads", id) as ProjectListsRow | undefined;
      if (kept && Array.isArray(kept.prs)) {
        nextLists[project.name] = kept;
        changed = true;
      }
    }
  }

  if (changed) {
    timelineStore.setState(s => ({
      runsByProject: { ...s.runsByProject, ...nextRuns },
      listsByProject: { ...s.listsByProject, ...nextLists },
      version: s.version + 1,
    }));
  }
}

export function setTimelineFilter(patch: Partial<TimelineFilter>) {
  timelineStore.setState(s => ({ filter: { ...s.filter, ...patch } }));
}

export function setTimelineZoom(pxPerMin: number) {
  const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, pxPerMin));
  timelineStore.setState({ pxPerMin: clamped });
}

export function toggleTimelineGroup(id: TimelineGroupId) {
  timelineStore.setState(s => ({
    collapsed: { ...s.collapsed, [id]: !s.collapsed[id] },
  }));
}

export function runDetailKey(project: string, runId: number, host: string | null) {
  return `${project}\n${host ?? ""}#${runId}`;
}

export function selectTimelineRow(row: TimelineRow | null) {
  timelineStore.setState({ selectedId: row?.id ?? null });
  if (row && row.runId !== null && row.projectId) {
    void loadRunDetail(row.project, row.projectId, row.runId, row.runHost, false);
  }
}

async function loadRunDetail(project: string, projectId: string, runId: number, host: string | null, refresh: boolean) {
  const key = runDetailKey(project, runId, host);
  const s = timelineStore.getState();
  if (!refresh && (s.runDetails[key] || s.detailLoading[key])) return;
  timelineStore.setState(cur => ({ detailLoading: { ...cur.detailLoading, [key]: true } }));
  try {
    const detail = await invoke<RunDetail>("center_project_run", {
      projectId,
      runId,
      host,
      refresh,
    });
    timelineStore.setState(cur => {
      const nextErr = { ...cur.detailErrors };
      delete nextErr[key];
      return {
        runDetails: { ...cur.runDetails, [key]: detail },
        detailLoading: { ...cur.detailLoading, [key]: false },
        detailErrors: nextErr,
      };
    });
  } catch (e) {
    timelineStore.setState(cur => ({
      detailLoading: { ...cur.detailLoading, [key]: false },
      detailErrors: { ...cur.detailErrors, [key]: reason(e) },
    }));
  }
}

function repoFromUrl(url: string): { host: string; repo: string } {
  try {
    const u = new URL(url);
    const parts = u.pathname.replace(/^\/+/, "").split("/");
    return { host: u.host, repo: parts.length >= 2 ? `${parts[0]}/${parts[1]}` : "" };
  } catch {
    return { host: "", repo: "" };
  }
}

function normalizeReview(value: string): "none" | "approved" | "changes_requested" {
  if (value === "approved" || value === "changes_requested") return value;
  return "none";
}

function visibleTopSessions(): AgentSession[] {
  return sessions.filter(s => sessionVisible(s) && !s.assistant && !s.parent && !s.reviewer && !s.background);
}

export type TimelineModelInput = Pick<
  TimelineStoreState,
  "filter" | "pxPerMin" | "runsByProject" | "listsByProject"
>;

/// Builds the full Timeline model from live Beep stores and fetched project runs/PRs.
export function deriveTimelineModel(store: TimelineModelInput, now = Date.now()): TimelineModel {
  const allProjects = projectRows() ?? [];
  const projects: TimelineProject[] = allProjects.map((p, index) => ({
    id: p.imported ? localProjectId(p.name) : null,
    name: p.name,
    repo: p.name,
    color: PROJECT_COLORS[index % PROJECT_COLORS.length],
    folders: p.machines.filter(m => m.folder).map(m => ({ machine_id: m.id, folder: m.folder })),
  }));

  const projectByRepo = new Map<string, TimelineProject>();
  for (const p of projects) {
    projectByRepo.set(p.name.toLowerCase(), p);
  }

  // Merge PRs from `state.git.items` and per-project `listsByProject`
  const prMap = new Map<string, TimelinePr>();
  const gitItems = state.git?.items ?? [];

  for (const item of gitItems) {
    if (item.kind !== "pull_request") continue;
    const matched = projectByRepo.get(item.repo.toLowerCase()) ?? null;
    const project = matched?.name ?? item.repo;
    const key = `${project}#${item.number}`;
    prMap.set(key, {
      key,
      project,
      projectId: matched?.id ?? null,
      host: item.host,
      repo: item.repo,
      number: item.number,
      title: item.title,
      url: item.url,
      draft: item.draft,
      authored: item.authored,
      reviewRequested: item.review_requested,
      review: normalizeReview(item.review),
      checksFailing: item.checks_failing,
      hasStatusMetadata: true,
      openedAt: item.opened_at ?? item.updated_at,
      updatedAt: item.updated_at,
      branch: null,
    });
  }

  for (const [projectName, list] of Object.entries(store.listsByProject)) {
    const matched = projectByRepo.get(projectName.toLowerCase()) ?? null;
    for (const pr of list.prs) {
      const key = `${projectName}#${pr.number}`;
      const existing = prMap.get(key);
      if (existing) {
        if (pr.created_at > 0 && (!existing.openedAt || pr.created_at < existing.openedAt)) {
          existing.openedAt = pr.created_at;
        }
        continue;
      }
      const parsed = repoFromUrl(pr.url);
      prMap.set(key, {
        key,
        project: projectName,
        projectId: matched?.id ?? localProjectId(projectName),
        host: parsed.host,
        repo: parsed.repo || projectName,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        draft: pr.draft,
        authored: pr.mine,
        reviewRequested: false,
        review: "none",
        checksFailing: false,
        hasStatusMetadata: false,
        openedAt: pr.created_at,
        updatedAt: pr.created_at,
        branch: null,
      });
    }
  }

  // Collect workflow runs across projects and wire `ChecksRow.run_id` back to PRs + runs
  const runs: TimelineRun[] = [];
  for (const [projectName, row] of Object.entries(store.runsByProject)) {
    const projectId = projectByRepo.get(projectName.toLowerCase())?.id ?? localProjectId(projectName);
    const projectRuns = new Map<string, TimelineRun>();
    const projectRunsById = new Map<number, TimelineRun>();

    for (const r of row.runs ?? []) {
      const tr = toTimelineRun(projectName, projectId, r);
      runs.push(tr);
      projectRuns.set(`${r.host ?? ""}#${r.id}`, tr);
      if (!projectRunsById.has(r.id)) projectRunsById.set(r.id, tr);
    }

    for (const chk of row.checks ?? []) {
      const pr = prMap.get(`${projectName}#${chk.number}`);
      if (pr) {
        if (chk.state === "failed") pr.checksFailing = true;
        pr.hasStatusMetadata = true;
      }
      if (chk.run_id !== undefined) {
        const matchedRun = projectRuns.get(`${chk.host ?? ""}#${chk.run_id}`) ?? projectRunsById.get(chk.run_id);
        if (matchedRun) {
          if (!matchedRun.pullRequests.includes(chk.number)) {
            matchedRun.pullRequests = [...matchedRun.pullRequests, chk.number];
          }
          if (pr && !pr.branch && matchedRun.branch && matchedRun.branch !== "main" && matchedRun.branch !== "master" && !matchedRun.branch.startsWith("gh-readonly-queue/")) {
            pr.branch = matchedRun.branch;
          }
        }
      }
    }
  }

  // Match sessions to PRs via prSession cache and session WorkPlace
  const prUrlBySession = new Map<string, string>();
  for (const pr of prMap.values()) {
    const linked = prSession(pr.url, bump);
    if (linked && linked !== "checking") {
      prUrlBySession.set(`${linked.machine_id}:${linked.agent}:${linked.id}`, pr.url);
    }
  }

  const timelineSessions: TimelineSession[] = visibleTopSessions().map(s => {
    const place = placeOf(s);
    const key = `${s.machine_id}:${s.agent}:${s.id}`;
    return {
      key,
      machineId: s.machine_id,
      machineName: s.machine_name,
      id: s.id,
      agent: s.agent,
      title: s.title,
      cwd: s.cwd,
      status: s.status,
      doing: s.doing,
      startedAt: s.started_at,
      lastActivity: s.last_activity,
      external: s.external,
      asking: s.status === "asking" || s.question !== null,
      questionText: s.question ? (s.question.detail ? `${s.question.text}: ${s.question.detail}` : s.question.text) : null,
      branch: place?.branch ?? null,
      repo: place ? placeRepo(place) : null,
      mainFolder: place?.main ?? null,
      linkedPrUrl: prUrlBySession.get(key) ?? null,
    };
  });

  // Include projects that appeared only in PRs or runs
  const knownNames = new Set(projects.map(p => p.name));
  for (const pr of prMap.values()) {
    if (!knownNames.has(pr.project)) {
      knownNames.add(pr.project);
      projects.push({
        id: pr.projectId,
        name: pr.project,
        repo: pr.repo,
        color: PROJECT_COLORS[projects.length % PROJECT_COLORS.length],
        folders: [],
      });
    }
  }

  return buildTimeline({
    now,
    projects,
    prs: [...prMap.values()],
    runs,
    sessions: timelineSessions,
    filter: store.filter,
    pxPerMin: store.pxPerMin,
  });
}

function toTimelineRun(project: string, projectId: string, r: RunRow): TimelineRun {
  return {
    key: `${project}:${r.host ?? ""}#${r.id}`,
    id: r.id,
    number: r.number,
    project,
    projectId,
    host: r.host ?? null,
    workflow: r.workflow,
    title: r.title,
    branch: r.branch,
    event: r.event,
    state: r.state,
    url: r.url,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    progress: r.progress
      ? {
          job: r.progress.job,
          jobsDone: r.progress.jobs_done,
          jobs: r.progress.jobs,
          stepName: r.progress.step?.name ?? null,
        }
      : null,
    pullRequests: r.pull_requests ? [...r.pull_requests] : [],
  };
}

/// Opens the linked agent session in Beep's session pane.
export function openTimelineSession(row: TimelineRow): boolean {
  if (!row.agent) return false;
  const session = sessions.find(s => s.machine_id === row.agent!.machineId && s.id === row.agent!.sessionId);
  if (!session) return false;
  return go("pane", { agent: session });
}

/// Starts or prepares an agent to fix a failing PR/run.
export function fixTimelineRow(row: TimelineRow) {
  const detail = row.runId !== null
    ? timelineStore.getState().runDetails[runDetailKey(row.project, row.runId, row.runHost)]
    : null;
  if (detail) {
    go("projects", { project: row.project });
    fixRun(row.project, detail);
    return;
  }

  const project = (projectRows() ?? []).find(p => p.name === row.project);
  const machines = state.home?.machines ?? [];
  if (project) {
    const start = projectStart(project, machines);
    const prompt = row.prNumber
      ? `Investigate and fix the failing checks on PR #${row.prNumber} (${row.title})${row.url ? `\n${row.url}` : ""}.`
      : `Investigate and fix the failing workflow on ${row.branch ?? row.project}: ${row.title}.`;
    go("pane", {
      agentnew: {
        prompt,
        at: start,
        assistant: false,
      },
    });
    return;
  }

  if (row.url) void openUrl(row.url);
}

/// Opens the row's URL externally, falling back to its project tile.
export function openTimelineExternal(row: TimelineRow) {
  if (row.url) {
    void openUrl(row.url);
    return;
  }
  openTimelineProject(row);
}

/// Opens the row's PR or Actions run inside the project page.
export function openTimelineProject(row: TimelineRow) {
  if (!row.projectId) return;
  if (row.kind === "pr") {
    go("projects", {
      project: row.project,
      tile: row.prNumber !== null ? `pr:${row.prNumber}` : "prs",
    });
    return;
  }
  go("projects", {
    project: row.project,
    tile: row.runId !== null ? "actions" : "prs",
    run: row.runId !== null && row.runHost ? { id: row.runId, host: row.runHost } : null,
  });
}
