// A project's open issues and pull requests.
import type { invoke as Invoke } from "../../ui/tauri.ts";
import type { Ago } from "../../ui/format.ts";
import { plural, reason } from "../../ui/format.ts";
import { openMenu, type MenuItem } from "../../ui/menu.tsx";
import { makeSectionLoader, PageCache, type SectionStore } from "../../ui/pagecache.ts";
import type { Pushed } from "../../ui/snapshot-state.ts";
import type { ThreadAction, ThreadActions } from "../../screens/project/threaddetail-view.tsx";
import type { AgentButtonItem } from "../review/feedback-view.tsx";
import type { ProjectPick } from "../../stores/agents/agentmodels.ts";
import { AGENT_ACTIVE } from "../../stores/agents/sessionmenu-state.ts";
import { agentLabel } from "../../stores/project/projects-state.ts";
import { reuseRows } from "../../stores/project/runs-state.ts";
import type { TaskSession } from "../../stores/project/projectbar.ts";
import type { AgentButtonOpts, SessionState } from "./composer.tsx";
import type { ProjectRef } from "../../stores/project/localid.ts";
import { sameLogin } from "../../stores/project/team-state.ts";

/// An open issue (IssueRow).
export interface IssueRow {
  number: number;
  title: string;
  labels: string[];
  author: string;
  /// In milliseconds since the Unix epoch.
  opened_at: number;
  comments: number;
  url: string;
  /// A pull request is linked to it, to close it. Missing from a list kept by an older app.
  linked_pr?: boolean;
  /// The forge logins it is assigned to.
  assignees: string[];
}

/// An issue as the desktop sends it or an older app kept it, maybe without its assignees.
type ReadIssue = Omit<IssueRow, "assignees"> & { assignees?: string[] };

/// `issues` with their assignees, none where a list kept by an older app has no field for them.
const withAssignees = (issues: readonly ReadIssue[]): IssueRow[] => issues.map(issue => ({ ...issue, assignees: issue.assignees ?? [] }));

/// An open pull request of the project's, anyone's (PullRequestRow).
export interface PullRequestRow {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  /// Opened by the account the host's CLI is signed in as.
  mine: boolean;
  /// In milliseconds since the Unix epoch.
  created_at: number;
  /// Missing from a list kept by an older app.
  labels?: string[];
}

/// The branch a pull request is made from (PullRequestHead).
export interface PullRequestHead {
  number: number;
  branch: string;
  /// The branch is in a fork, so `origin` lacks it.
  fork: boolean;
}

/// The line under an issue: who opened it, when, and its comments.
export function issueMeta(i: Partial<Pick<IssueRow, "author" | "opened_at" | "comments">>, ago: Ago) {
  const out = [`opened by ${i.author || "someone"}`];
  if (i.opened_at) out.push(ago(i.opened_at));
  if (i.comments) out.push(plural(i.comments, "comment", "comments"));
  return out.join(" · ");
}

/// Every open pull request, the newest first.
export function sortedPrs(prs: readonly PullRequestRow[]): PullRequestRow[] {
  return [...prs].sort((a, b) => b.created_at - a.created_at || b.number - a.number);
}

/// The pieces under a pull request: who opened it, and when.
export function prMeta(pr: PullRequestRow, ago: Ago) {
  const out = [pr.mine ? "you" : pr.author || "someone"];
  if (pr.created_at) out.push(ago(pr.created_at));
  return out;
}

/// What Work on it puts in the bar for an issue.
export function issuePrompt(issue: Pick<IssueRow, "number" | "title" | "url">) {
  return `Work on issue #${issue.number}: ${issue.title} (${issue.url}). Read the issue and its comments first, then propose and implement a fix.`;
}

/// The longest slug of a title an issue's branch takes.
const BRANCH_SLUG = 30;

/// The branch Work on it suggests: "issue-52-app-crashes-when-the-phone",
/// the title's words cut at a word to fit `BRANCH_SLUG`.
export function issueBranch(number: number, title: string) {
  let slug = String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  if (slug.length > BRANCH_SLUG) {
    const cut = slug.slice(0, BRANCH_SLUG);
    const at = cut.lastIndexOf("-");
    slug = at > 0 ? cut.slice(0, at) : cut;
  }

  return slug ? `issue-${number}-${slug}` : `issue-${number}`;
}

/// The project's lists as last read (ListsRow).
export interface ListsRow {
  prs: PullRequestRow[];
  prs_error: string | null;
  issues: ReadIssue[];
  issues_error: string | null;
}

/// The thread a discussion starts from.
export type DiscussionTopic = Pick<IssueRow, "number" | "title" | "url"> & { kind: "issue" | "pr" };

/// The project page's thread actions. The menu can fill the bar, and the
/// agent pickers start a session at once.
export interface RepoActs {
  workOn: (issue: IssueRow) => void;
  startIssue: (issue: IssueRow, pick: ProjectPick, machine: string | null) => Promise<void>;
  discuss: (topic: DiscussionTopic) => void;
  workOnPr: (pr: PullRequestRow) => Promise<void>;
  prSession: (url: string, redraw: () => void) => TaskSession | "checking" | null;
  startPrWork: (pr: PullRequestRow, pick: ProjectPick, machine: string | null) => Promise<void>;
  reviewPr: (pr: PullRequestRow) => Promise<void>;
  startReview: (pr: PullRequestRow, pick: ProjectPick, machine: string | null) => Promise<void>;
  /// The agent button's picker, whose pick runs `start`.
  button: (key: string, o: AgentButtonOpts) => AgentButtonItem;
  /// The session that reviewed the PR before, which Open review opens.
  reviewOf: (pr: PullRequestRow) => TaskSession | null;
  openSession: (s: TaskSession) => void;
  /// The session working on the issue, which its button opens.
  issueSession: (issue: IssueRow) => SessionState | null;
  /// The team's logins an issue can be assigned to; none without a team.
  assignees: () => readonly string[];
  assign: (issue: IssueRow, login: string) => Promise<void>;
}

/// What the window hands `makeThreads`.
export interface ThreadDeps {
  invoke: typeof Invoke;
  redraw: () => void;
  openUrl: (url: string) => unknown;
  /// Where the lists are kept between windows; in memory only without it.
  kept?: SectionStore<KeptThreads>;
}

/// A project's lists as the page cache keeps them.
export interface KeptThreads {
  issues: ReadIssue[] | null;
  prs: PullRequestRow[] | null;
}

/// One project's lists: undefined while they load.
interface ProjectThreads {
  issues: IssueRow[] | null | undefined;
  prs: PullRequestRow[] | null | undefined;
  issuesError: string;
  prsError: string;
  busy: Set<string>;
  failed: Map<string, string>;
}

export function makeThreads(deps: ThreadDeps) {
  const { invoke, redraw, openUrl } = deps;
  const kept = deps.kept ?? new PageCache(null).section<KeptThreads>("threads");
  const all = new Map<string, ProjectThreads>();

  /// A project's lists, from the cache until they are read.
  const of = (id: string) => {
    let s = all.get(id);
    if (!s) {
      const k = kept.get(id);
      s = { issues: k === undefined ? undefined : k.issues && withAssignees(k.issues), prs: k?.prs, issuesError: "", prsError: "", busy: new Set(), failed: new Map() };
      all.set(id, s);
    }
    return s;
  };

  const { load, ensure, bumpPush, forget: forgetLoad } = makeSectionLoader(kept, async (id, force, current) => {
    const s = of(id);
    if (s.issues !== undefined) queueMicrotask(redraw);
    try {
      const lists = await invoke<ListsRow | null>("center_project_lists", { projectId: id, refresh: force });
      if (current()) apply(id, s, lists);
    } catch (e) {
      if (current()) fail(s, reason(e));
    }
  }, { after: () => redraw() });

  function apply(id: string, s: ProjectThreads, lists: ListsRow | null) {
    const was = [s.issues, s.prs, s.issuesError, s.prsError];
    s.issuesError = lists?.issues_error ?? "";
    s.prsError = lists?.prs_error ?? "";
    s.issues = lists && !lists.issues_error ? reuseRows(s.issues, withAssignees(lists.issues), i => i.number) : s.issues ?? [];
    s.prs = lists && !lists.prs_error ? reuseRows(s.prs, lists.prs, pr => pr.number) : s.prs ?? null;
    if (lists && !lists.issues_error && !lists.prs_error) kept.put(id, { issues: s.issues, prs: s.prs });
    return [s.issues, s.prs, s.issuesError, s.prsError].some((now, i) => now !== was[i]);
  }

  function fail(s: ProjectThreads, error: string) {
    const was = [s.issues, s.prs, s.issuesError, s.prsError];
    s.issuesError = s.prsError = error;
    s.issues ??= [];
    s.prs ??= null;
    return [s.issues, s.prs, s.issuesError, s.prsError].some((now, i) => now !== was[i]);
  }

  /// Takes the lists a project update pushed, as the newest.
  function take(id: string, pushed: Pushed<ListsRow | null>) {
    bumpPush(id);
    const changed = "error" in pushed ? fail(of(id), pushed.error) : apply(id, of(id), pushed.value);
    if (changed) redraw();
  }

  /// Runs `work` for row `key`, showing it busy and its error.
  async function act(id: string, key: string, work: () => Promise<void>) {
    const s = of(id);
    if (s.busy.has(key)) return;
    s.busy.add(key);
    s.failed.delete(key);
    redraw();
    try {
      await work();
    } catch (e) {
      s.failed.set(key, reason(e));
    } finally {
      s.busy.delete(key);
      redraw();
    }
  }

  /// A pull request's work, review and discussion actions on the project page.
  function prButtons(project: ProjectRef, ctx: RepoActs, pr: PullRequestRow): ThreadActions {
    const s = of(project.project_id), n = pr.number;
    const row = () => s.prs?.find(p => p.number === n) ?? pr;
    const session = ctx.prSession(pr.url, redraw);
    const work = ctx.button(`pr-work ${project.project_id}\n${n}`, {
      project: project.name, machine: null, choose: true,
      label: "Work on PR", hint: "Start an agent on this pull request's branch",
      session: session === "checking" ? { kind: "checking" }
        : session ? { kind: "done", label: "Continue", hint: "Open the session that created this PR", open: () => ctx.openSession(session) }
        : s.busy.has(`c${n}`) ? { kind: "starting" } as unknown as SessionState : null,
      start: (pick, machine) => ctx.startPrWork(row(), pick, machine),
    });
    const buttons: ThreadActions["buttons"] = [{ kind: "agent", key: "continue", button: work.button, state: work.state }];
    let reviewError = "";
    const reviewed = ctx.reviewOf(pr);
    if (reviewed && !AGENT_ACTIVE.has(reviewed.status)) {
      buttons.push({ kind: "run", key: "open-review", label: "Open review", primary: false, disabled: false, title: "Opens the agent's review of this PR. Right-click to review it again.", run: () => ctx.openSession(reviewed) });
    } else {
      const review = ctx.button(`pr-review ${project.project_id}\n${n}`, {
        project: project.name, machine: null, choose: true,
        label: "Review with agent", hint: "Pick a model: an agent reviews this PR and posts its comments on it",
        session: reviewed ? { kind: "running", label: "Reviewing", agent: agentLabel(reviewed.agent), hint: "Open the review", open: () => ctx.openSession(reviewed) }
          : s.busy.has(`a${n}`) ? { kind: "starting" } as unknown as SessionState : null,
        start: (pick, machine) => ctx.startReview(row(), pick, machine),
      });
      reviewError = review.error;
      buttons.push({ kind: "agent", key: "agent-review", button: review.button, state: review.state });
    }
    buttons.push(discussionButton(ctx, { ...pr, kind: "pr" }));
    return { buttons, error: work.error || reviewError || s.failed.get(`c${n}`) || s.failed.get(`a${n}`) || null };
  }

  /// An open issue's work and discussion actions on the project page.
  function issueButtons(project: ProjectRef, ctx: RepoActs, i: IssueRow): ThreadActions {
    const s = of(project.project_id), key = `w${i.number}`;
    const work = ctx.button(`issue-work ${project.project_id}\n${i.number}`, {
      project: project.name, machine: null, choose: true,
      label: "Work on it", hint: "Pick a model: an agent starts on a new branch for this issue",
      session: ctx.issueSession(i) ?? (s.busy.has(key) ? { kind: "starting" } as unknown as SessionState : null),
      start: (pick, machine) => ctx.startIssue(s.issues?.find(x => x.number === i.number) ?? i, pick, machine),
    });
    return {
      buttons: [{ kind: "agent", key: "work", button: work.button, state: work.state }, discussionButton(ctx, { ...i, kind: "issue" })],
      error: work.error || s.failed.get(key) || s.failed.get(`g${i.number}`) || null,
    };
  }

  function discussionButton(ctx: RepoActs, topic: DiscussionTopic): ThreadAction {
    return { kind: "run", key: "discuss", label: "Discuss with agent", primary: false, disabled: false, title: "Fill the agent prompt for this thread", run: () => ctx.discuss(topic) };
  }

  /// A pull request row's right-click menu: what its buttons do.
  function prMenu(e: MouseEvent, project: ProjectRef, ctx: RepoActs, pr: PullRequestRow) {
    const n = pr.number;
    const items = (): MenuItem[] => {
      const session = ctx.prSession(pr.url, () => update(items()));
      const actions: MenuItem[] = [{ label: "Open on forge", on: () => openUrl(pr.url) }];
      if (session === "checking") actions.push({ label: "Finding session", disabled: true, on: () => {} });
      else if (session) actions.push({ label: "Continue", on: () => ctx.openSession(session) });
      else actions.push({ label: "Work on PR", on: () => void act(project.project_id, `c${n}`, () => ctx.workOnPr(pr)) });

      const reviewed = ctx.reviewOf(pr);
      if (reviewed) actions.push({ label: "Open review", on: () => ctx.openSession(reviewed) });
      actions.push({ label: reviewed ? "Review again" : "Agent review", on: () => void act(project.project_id, `a${n}`, () => ctx.reviewPr(pr)) });
      return actions;
    };
    const update = openMenu(e, `#${n} ${pr.title}`, items());
  }

  /// An issue row's right-click menu: what its buttons do.
  function issueMenu(e: MouseEvent, project: ProjectRef, ctx: RepoActs, i: IssueRow) {
    const logins = ctx.assignees().filter(login => !i.assignees.some(assignee => sameLogin(assignee, login)));
    const assign: MenuItem[] = logins.length ? [{ kind: "section", label: "Assign to", items: logins.map(login => ({ label: login, on: () => void act(project.project_id, `g${i.number}`, () => ctx.assign(i, login)) })) }] : [];
    openMenu(e, `#${i.number} ${i.title}`, [
      { label: "Open on forge", on: () => openUrl(i.url) },
      { label: "Work on it", on: () => ctx.workOn(i) },
      ...assign,
    ]);
  }

  return {
    load,
    take,
    ensure,
    forget: (id: string) => {
      all.delete(id);
      forgetLoad(id, true);
    },
    issues: (id: string) => of(id).issues,
    issuesError: (id: string) => of(id).issuesError,
    prs: (id: string) => of(id).prs,
    prsError: (id: string) => of(id).prsError,
    prButtons,
    issueButtons,
    prMenu,
    issueMenu,
  };
}
