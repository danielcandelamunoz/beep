import { expect, test } from "@playwright/test";
import { openDesktop, projectName } from "./harness.ts";

const NOW = Date.UTC(2026, 10, 29, 14, 0, 0);
const MIN = 60_000;

function fixtureResponses() {
  const projects = [
    { name: projectName, url: `https://example.test/${projectName}`, machine_id: "build-box", machine_name: "build-box", folder: "/srv/example/widget", cloned: true },
  ];
  const running = [
    {
      kind: "agent", machine_id: "build-box", machine_name: "build-box", id: "sess-1", agent: "claude",
      title: "Fix flaky check", cwd: "/srv/example/widget", status: "working", doing: "cargo test",
      started_at: NOW - 25 * MIN, last_activity: NOW - MIN, external: false, question: null,
    },
  ];
  const home = {
    machines: [{ id: "build-box", name: "build-box", online: true, can_host: true, seen_at: NOW, version: "0.9.0", env: null, apps: [], gpus: [], capabilities: [], agents: 1, stats: null }],
    projects,
    running,
    needs_you: [],
  };
  const git_items = {
    hosts: [{ host: "github.com", kind: "github", account: "tester", error: null }],
    items: [
      {
        host: "github.com", repo: projectName, number: 42, kind: "pull_request",
        title: "fix(proto): append turn fields", url: `https://github.com/${projectName}/pull/42`,
        updated_at: NOW - 5 * MIN, opened_at: NOW - 70 * MIN,
        authored: true, assigned: false, review_requested: false, draft: false,
        review: "none", checks_failing: true,
      },
      {
        host: "github.com", repo: projectName, number: 43, kind: "pull_request",
        title: "feat(ui): horizontal gantt screen", url: `https://github.com/${projectName}/pull/43`,
        updated_at: NOW - 10 * MIN, opened_at: NOW - 55 * MIN,
        authored: true, assigned: false, review_requested: false, draft: false,
        review: "approved", checks_failing: false,
      },
      {
        host: "github.com", repo: projectName, number: 44, kind: "pull_request",
        title: "chore(ci): cache workspace builds", url: `https://github.com/${projectName}/pull/44`,
        updated_at: NOW - 2 * MIN, opened_at: NOW - 15 * MIN,
        authored: true, assigned: false, review_requested: false, draft: false,
        review: "none", checks_failing: false,
      },
    ],
  };
  const center_project_runs = {
    synced_at: NOW,
    error: null,
    rate_limited_until: null,
    hosts: [{ host: "github.com", kind: "github", repo: projectName, primary: true, synced_at: NOW, error: null, rate_limited_until: null }],
    checks: [
      { number: 42, state: "failed", run_id: 901, progress: null, host: "github.com" },
      { number: 43, state: "passed", run_id: 902, progress: null, host: "github.com" },
      { number: 44, state: "running", run_id: 903, progress: { job: "desktop-check", job_started_at: NOW - 4 * MIN, jobs_done: 3, jobs: 6, step: null }, host: "github.com" },
    ],
    runs: [
      {
        id: 900, number: 900, workflow: "ci", title: "Release 0.9.0", branch: "main", event: "push", actor: "tester",
        state: "passed", url: `https://github.com/${projectName}/actions/runs/900`,
        started_at: NOW - 45 * MIN, finished_at: NOW - 35 * MIN, progress: null, pull_requests: [], host: "github.com",
      },
      {
        id: 901, number: 901, workflow: "clippy", title: "fix(proto): append turn fields", branch: "fix/proto", event: "pull_request", actor: "tester",
        state: "failed", url: `https://github.com/${projectName}/actions/runs/901`,
        started_at: NOW - 22 * MIN, finished_at: NOW - 12 * MIN, progress: null, pull_requests: [42], host: "github.com",
      },
      {
        id: 902, number: 902, workflow: "ci", title: "feat(ui): horizontal gantt screen", branch: "feat/gantt", event: "pull_request", actor: "tester",
        state: "passed", url: `https://github.com/${projectName}/actions/runs/902`,
        started_at: NOW - 50 * MIN, finished_at: NOW - 40 * MIN, progress: null, pull_requests: [43], host: "github.com",
      },
      {
        id: 903, number: 903, workflow: "ci", title: "chore(ci): cache workspace builds", branch: "chore/cache", event: "pull_request", actor: "tester",
        state: "running", url: `https://github.com/${projectName}/actions/runs/903`,
        started_at: NOW - 4 * MIN, finished_at: null,
        progress: { job: "desktop-check", job_started_at: NOW - 4 * MIN, jobs_done: 3, jobs: 6, step: null },
        pull_requests: [44], host: "github.com",
      },
    ],
  };
  const center_project_run = {
    run: center_project_runs.runs[1],
    jobs: [{ id: 1, name: "cargo-clippy", state: "failed", started_at: NOW - 22 * MIN, finished_at: NOW - 12 * MIN, steps: [], url: "" }],
    log: { job: "cargo-clippy", step: "Run clippy", text: "error: too many arguments", truncated: false },
    error: null,
    rate_limited_until: null,
  };
  const agent_sessions = running.map(r => ({ ...r, assistant: false, persona: null }));
  const agent_places = { kind: "found", places: [{ folder: "/srv/example/widget", main: "/srv/example/widget", linked: false, branch: "feat/solo-work", origin: `https://github.com/${projectName}.git` }] };

  return {
    center_home: home,
    git_items,
    center_project_runs,
    center_project_lists: { prs: [], prs_error: null, issues: [], issues_error: null },
    center_project_run,
    agent_sessions,
    agent_places,
    center_find_prompts: [],
  };
}

test("timeline opens from sidebar, groups PRs and sessions, filters, and opens inspector drawer", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await openDesktop(page, false, fixtureResponses());

  const navBtn = page.locator("#side").getByRole("button", { name: "Timeline", exact: true });
  await expect(navBtn).toBeVisible();
  await navBtn.click();

  const screen = page.locator(".tlg-screen");
  await expect(screen).toBeVisible();
  await expect(screen.getByText("fix(proto): append turn fields")).toBeVisible();
  await expect(screen.getByText("feat(ui): horizontal gantt screen")).toBeVisible();
  await expect(screen.getByText("chore(ci): cache workspace builds")).toBeVisible();
  await expect(screen.getByText("Fix flaky check")).toBeVisible();

  // Need-you pill filters out running/working rows that do not need action
  const needBtn = screen.getByRole("button", { name: /need you/i });
  await needBtn.click();
  await expect(needBtn).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByText("fix(proto): append turn fields")).toBeVisible();
  await expect(screen.getByText("chore(ci): cache workspace builds")).toBeHidden();
  await needBtn.click();

  // Display menu opens, blocks Timeline shortcuts while open, and closes cleanly on Escape
  await screen.getByRole("button", { name: "Display options" }).click();
  const menu = page.getByRole("menu", { name: "Display options" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.getByRole("complementary", { name: "Timeline details" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Clicking a failing row opens the inspector drawer with its job log and closes on Escape
  await screen.locator(".tlg-row-l", { hasText: "fix(proto): append turn fields" }).click();
  const drawer = screen.getByRole("complementary", { name: "Timeline details" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("error: too many arguments");
  await expect(drawer.getByRole("button", { name: "Fix with agent" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});
