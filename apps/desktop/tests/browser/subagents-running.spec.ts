import { expect, test } from "@playwright/test";
import { openDesktop } from "./harness.ts";

const parent = {
  kind: "agent" as const,
  machine_id: "build-box",
  machine_name: "build-box",
  id: "parent-one",
  agent: "agy",
  title: "Audit the repository",
  cwd: "/srv/project",
  status: "idle" as const,
  doing: null,
  started_at: 100,
  last_activity: 220,
  external: false,
  question: null,
  subagents: 2,
};

const entries = (childState: "working" | "idle") => [
  { kind: "user", text: "Audit the repository", sent_at: 100 },
  { kind: "tool", sent_at: 130, text: `Audit desktop frontend [completed]\n[steps] 1\n[agent] agy on build-box\n[child] child-a@build-box ${childState} key-a` },
  { kind: "tool", sent_at: 135, text: `Audit node core [completed]\n[steps] 1\n[agent] agy on build-box\n[child] child-b@build-box ${childState} key-b` },
  { kind: "agent", text: "Waiting on results.", html: "<p>Waiting on results.</p>", sent_at: 140 },
];

test("an idle session with running child subagents stays Working until they finish", async ({ page }) => {
  const activePage = {
    session: parent,
    plan: [],
    earlier: 0,
    error: null,
    queued: 0,
    queued_messages: [],
    turns: 1,
    usage: null,
    entries: entries("working"),
  };
  await openDesktop(page, false, {
    center_home: { machines: [], projects: [], running: [parent], needs_you: [] },
    agent_sessions: [parent],
    agent_views: { [parent.id]: activePage },
  });
  await page.evaluate(({ activePage }) => {
    const invoke = window.__TAURI__.core.invoke;
    (window as unknown as { __pushFollow?: (next: unknown) => void }).__pushFollow = undefined;
    window.__TAURI__.core.invoke = async <T>(command: string, args?: Record<string, unknown>) => {
      if (command !== "agent_follow" || args?.session !== "parent-one") return invoke<T>(command, args);
      const channel = args.onEvent as { onmessage(value: unknown): void };
      (window as unknown as { __pushFollow?: (next: unknown) => void }).__pushFollow = next => channel.onmessage(next);
      channel.onmessage({
        kind: "snapshot",
        resumed: false,
        cursor: { start: 0, next: activePage.entries.length, fingerprint: "1" },
        page: activePage,
        modes: null,
        tasks: [],
      });
      return new Promise<T>(() => {});
    };
  }, { activePage });

  await page.evaluate(agent => window.__navigation.open({ agent }), parent);
  await expect(page.locator(".dstate.run")).toHaveText("Working");
  await expect(page.locator("#agbody")).toContainText("Waiting for 2 subagents");
  await expect(page.locator("#agbody")).toContainText("Audit desktop frontend");

  // Once the subagents settle to idle, the header and turn return to Idle/Worked.
  const settledSession = { ...parent, subagents: 0 };
  const settledEntries = entries("idle");
  await page.evaluate(({ settledSession, settledEntries }) => {
    (window as unknown as { __pushFollow: (next: unknown) => void }).__pushFollow({
      kind: "snapshot",
      resumed: false,
      cursor: { start: 0, next: settledEntries.length, fingerprint: "2" },
      page: {
        session: settledSession,
        plan: [],
        earlier: 0,
        error: null,
        queued: 0,
        queued_messages: [],
        turns: 1,
        usage: null,
        entries: settledEntries,
      },
      modes: null,
      tasks: [],
    });
  }, { settledSession, settledEntries });
  await expect(page.locator(".dstate")).toHaveText("Idle");
  await expect(page.locator("#agbody")).not.toContainText("Waiting for 2 subagents");
});
