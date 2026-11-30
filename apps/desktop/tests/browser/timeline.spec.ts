import { expect, test } from "@playwright/test";
import { openDesktop, projectName } from "./harness.ts";

const NOW_MS = Date.UTC(2026, 10, 29, 14, 30, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function timelineFixtures() {
  const folder = "/srv/example/widget";
  const projects = [
    { name: projectName, url: `https://example.test/${projectName}`, machine_id: "build-box", machine_name: "build-box", folder, cloned: true },
  ];
  const running = [
    {
      kind: "agent",
      machine_id: "build-box",
      machine_name: "build-box",
      id: "sess-1",
      agent: "claude",
      title: "Build timeline",
      cwd: folder,
      status: "working",
      doing: "Running tests",
      started_at: NOW_MS - 3600_000,
      last_activity: NOW_MS - 60_000,
      external: false,
      question: null,
      assistant: false,
      persona: null,
    },
    {
      kind: "agent",
      machine_id: "gpu-box",
      machine_name: "gpu-box",
      id: "sess-2",
      agent: "codex",
      title: "Fix flaky test",
      cwd: "/srv/example/web",
      status: "idle",
      doing: null,
      started_at: NOW_MS - 7200_000,
      last_activity: NOW_MS - 600_000,
      external: false,
      question: null,
      assistant: false,
      persona: null,
    },
  ];
  const home = {
    machines: [
      { id: "build-box", name: "build-box", online: true, can_host: true, seen_at: NOW_MS, version: "0.9.0", env: null, apps: [], gpus: [], capabilities: [], agents: 1, stats: null },
      { id: "gpu-box", name: "gpu-box", online: true, can_host: true, seen_at: NOW_MS, version: "0.9.0", env: null, apps: [], gpus: [], capabilities: [], agents: 1, stats: null },
    ],
    projects,
    running,
    needs_you: [],
  };

  const turns = [
    {
      machine_id: "build-box",
      machine_name: "build-box",
      session: "sess-1",
      agent: "claude",
      cwd: folder,
      title: "Build timeline",
      at: NOW_SEC - 180,
      from: "user",
      text: "Wire the live session view beside the timeline",
      ended_at: null,
      stop: null,
      tools: [15, 45, 90],
      questions: [{ asked: 60, answered: null }],
      steers: [{ at: 30, text: "Keep the composer live" }],
      reply: "",
    },
    {
      machine_id: "gpu-box",
      machine_name: "gpu-box",
      session: "sess-2",
      agent: "codex",
      cwd: "/srv/example/web",
      title: "Fix flaky test",
      at: NOW_SEC - 720,
      from: "user",
      text: "Fix the flaky integration test",
      ended_at: NOW_SEC - 620,
      stop: "end_turn",
      tools: [12, 50],
      questions: [],
      steers: [],
      reply: "Stabilized the retry wait and verified 10 runs.",
    },
    {
      machine_id: "build-box",
      machine_name: "build-box",
      session: "sess-1",
      agent: "claude",
      cwd: folder,
      title: "Build timeline",
      at: NOW_SEC - 3 * 3600,
      from: "user",
      text: "Design the persistent turn log format",
      ended_at: NOW_SEC - 3 * 3600 + 120,
      stop: "end_turn",
      tools: [10, 40],
      questions: [],
      steers: [],
      reply: "Added TimelineLog with JSONL persistence and compaction.",
    },
  ];

  // Initial agent_view only holds the newest turn (earlier: 2). Clicking the old turn triggers agent_older!
  const recentEntries = [
    { kind: "user", text: "Wire the live session view beside the timeline", html: "<p>Wire the live session view beside the timeline</p>", sent_at: NOW_SEC - 180 },
    { kind: "agent", text: "Mounting the timeline column next to the pane.", html: "<p>Mounting the timeline column next to the pane.</p>", sent_at: NOW_SEC - 120 },
  ];
  const olderEntries = [
    { kind: "user", text: "Design the persistent turn log format", html: "<p>Design the persistent turn log format</p>", sent_at: NOW_SEC - 3 * 3600 },
    { kind: "agent", text: "Added TimelineLog with JSONL persistence and compaction.", html: "<p>Added TimelineLog with JSONL persistence and compaction.</p>", sent_at: NOW_SEC - 3 * 3600 + 120 },
  ];

  return {
    center_home: home,
    agent_sessions: running,
    agent_timeline: {
      turns,
      more: false,
      needs_update: [{ machine_id: "old-box", machine_name: "old-box" }],
    },
    agent_view: {
      session: running[0],
      plan: [],
      entries: recentEntries,
      earlier: 2,
      error: null,
      queued: 0,
      queued_messages: [],
      turns: 2,
      usage: null,
    },
    agent_older: {
      entries: olderEntries,
      earlier: 0,
    },
  };
}

test("timeline shows session lines beside live conversation, jumps to old turns via agent_older, and supports keyboard nav", async ({ page }) => {
  await page.clock.setFixedTime(NOW_MS);
  await openDesktop(page, false, timelineFixtures());

  const navBtn = page.locator("#side").getByRole("button", { name: "Timeline", exact: true });
  await expect(navBtn).toBeVisible();
  await navBtn.click();

  const col = page.locator("#timeline");
  await expect(col).toBeVisible();
  await expect(col.getByText("old-box needs an update to show here")).toBeVisible();
  await expect(col.getByText("Wire the live session view beside the timeline")).toBeVisible();
  await expect(col.getByText("Keep the composer live")).toBeVisible();
  await expect(col.getByText("Asks you")).toBeVisible();
  await expect(col.getByText("Fix the flaky integration test")).toBeVisible();
  await expect(col.getByText(/quiet/)).toBeVisible();

  // Live session pane opens right beside the Timeline column with the composer live
  await expect(page.locator("#pane-box")).toBeVisible();
  await expect(page.locator("#agmsg")).toBeVisible();

  // Clicking the older turn loads earlier transcript entries via agent_older and reveals that turn
  await col.getByRole("button", { name: /Design the persistent turn log format/ }).click();
  await expect(page.locator("#pane-box").getByText("Added TimelineLog with JSONL persistence and compaction.")).toBeVisible();

  // Keyboard navigation moves between prompts and Enter opens
  const scroller = col.locator(".tline-scroll");
  await scroller.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(col.locator('.tline-mark[aria-current="true"]')).toContainText("Fix the flaky integration test");
});
