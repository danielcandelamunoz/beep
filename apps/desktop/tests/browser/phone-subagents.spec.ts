import { expect, test, type Locator, type Page } from "@playwright/test";
import { openDesktop } from "./harness.ts";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const parent = {
  kind: "agent" as const,
  machine_id: "build-box",
  machine_name: "build-box",
  id: "parent-one",
  agent: "agy",
  title: "Parent session",
  cwd: "/srv/project",
  status: "working" as "working" | "idle",
  doing: "Running subagents",
  started_at: 10,
  last_activity: 20,
  external: false,
  question: null,
  subagents: 2,
};

const childSession = {
  ...parent,
  id: "child-one",
  title: "Child session",
  doing: "Checking files",
  subagents: 0,
  parent: { machine_id: "build-box", id: "parent-one", key: "key-1" },
};

const nativeChild = {
  ...parent,
  id: "subagent:agy:native-one",
  title: "Native worker",
  external: true,
  subagents: 0,
};

const basePage = {
  plan: [{ content: "Run workers", status: "in_progress", started_at: 100, ended_at: null }],
  earlier: 200,
  error: null,
  queued: 0,
  queued_messages: [],
  turns: 2,
  usage: null,
};

const parentEntries = [
  { kind: "user", text: "First prompt", sent_at: 50 },
  { kind: "agent", text: "Earlier reply.\n\n".repeat(12), html: "<p>Earlier reply.</p>".repeat(12), sent_at: 60 },
  { kind: "user", text: "Spawn workers", sent_at: 90 },
  { kind: "tool", sent_at: 110, text: "Native worker [in_progress]\n[steps] 2\n[agent] self\n[session] subagent:agy:native-one" },
  { kind: "tool", sent_at: 120, text: "Child session [in_progress]\n[steps] 1\n[agent] agy on build-box\n[child] child-one@build-box working key-1" },
  { kind: "agent", text: "Started both workers.", html: "<p>Started both workers.</p>", sent_at: 130 },
];

async function openPhoneSession(page: Page, activeParent = parent) {
  const sessions = [activeParent, childSession];
  await openDesktop(page, false, {
    agent_sessions: sessions,
    project_sessions: sessions,
    agent_views: {
      [activeParent.id]: { ...basePage, session: activeParent, entries: parentEntries },
      [childSession.id]: { ...basePage, plan: [], earlier: 0, turns: 1, session: childSession, entries: [{ kind: "agent", text: "Inside child session.", html: "<p>Inside child session.</p>" }] },
      [nativeChild.id]: { ...basePage, plan: [], earlier: 0, turns: 1, session: nativeChild, entries: [{ kind: "agent", text: "Inside native worker.", html: "<p>Inside native worker.</p>" }] },
    },
  });
  await page.evaluate(agent => window.__navigation.open({ agent }), activeParent);
  await expect(page.locator("body")).toHaveClass(/mobile/);
}

async function raiseKeyboard(page: Page) {
  await page.locator("#agmsg").focus();
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => 480 });
    Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
    vv.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("body")).toHaveClass(/mb-kbd/);
}

async function tapAt(page: Page, locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

test("tapping running subagents in the conversation with the phone keyboard up opens their conversation", async ({ page }) => {
  await openPhoneSession(page);
  const nativeRow = page.locator(".dsubgrp [data-native]");
  await expect(nativeRow).toContainText("Native worker");

  await raiseKeyboard(page);
  await tapAt(page, nativeRow);
  await expect(page.locator("#agtitle")).toHaveText("Native worker");
  await expect(page.getByText("Inside native worker.")).toBeVisible();

  await tapAt(page, page.locator("#agnativeparent"));
  await expect(page.locator("#agtitle")).toHaveText("Parent session");

  await raiseKeyboard(page);
  const childRow = page.locator('.dsubgrp [data-kid="child-one@build-box"]');
  await tapAt(page, childRow);
  await expect(page.locator("#agtitle")).toHaveText("Child session");
  await expect(page.getByText("Inside child session.")).toBeVisible();
  await expect(page.locator("#agmsg")).not.toBeFocused();
});

test("tapping the waiting subagent line with the phone keyboard up opens the running subagent", async ({ page }) => {
  await openPhoneSession(page);
  const wait = page.locator("[data-wait]");
  await expect(wait).toContainText("Native worker");

  await raiseKeyboard(page);
  await tapAt(page, wait);
  await expect(page.locator("#agtitle")).toHaveText("Native worker");
  await expect(page.getByText("Inside native worker.")).toBeVisible();
});

test("tapping a subagent in the phone Subagents tab or Plan tray opens its chat view", async ({ page }) => {
  await openPhoneSession(page);
  await tapAt(page, page.locator('#agmnav button[data-mnav="subagents"]'));
  const subRow = page.locator(".agpview.subs [data-native]");
  await expect(subRow).toBeVisible();

  await tapAt(page, subRow);
  await expect(page.locator("#agtitle")).toHaveText("Native worker");
  await expect(page.locator("#agshell")).toHaveClass(/mb-log/);
  await expect(page.getByText("Inside native worker.")).toBeVisible();

  await tapAt(page, page.locator("#agnativeparent"));
  await expect(page.locator("#agtitle")).toHaveText("Parent session");

  await tapAt(page, page.locator(".ag-plan"));
  await tapAt(page, page.locator(".ag-steps button.it").first());
  await tapAt(page, page.locator(".ag-steps .subs [data-native]"));
  await expect(page.locator("#agtitle")).toHaveText("Native worker");
  await expect(page.getByText("Inside native worker.")).toBeVisible();
});

test("a streaming subagent step update during a touch press holds the row until release", async ({ page }) => {
  const streamParent = { ...parent, id: "parent-stream" };
  const streamBase = { ...basePage, earlier: 0 };
  const sessions = [childSession];
  const pages: Record<string, unknown> = {
    [streamParent.id]: { ...streamBase, session: streamParent, entries: parentEntries },
    [nativeChild.id]: { ...streamBase, plan: [], turns: 1, session: nativeChild, entries: [{ kind: "agent", text: "Inside native worker.", html: "<p>Inside native worker.</p>" }] },
  };
  await openDesktop(page, false, {
    agent_sessions: sessions,
    project_sessions: sessions,
    agent_views: pages,
  });
  await page.evaluate(initialPages => {
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "agent_follow" && args && typeof args.session === "string") {
        const channel = args.onEvent as { onmessage(msg: unknown): void };
        Reflect.set(window, `__follow_${args.session}`, channel);
        const snap = structuredClone(Reflect.get(initialPages, args.session)) as { earlier: number; entries: unknown[] };
        queueMicrotask(() => channel.onmessage({
          kind: "snapshot", resumed: false,
          cursor: { start: snap.earlier, next: snap.earlier + snap.entries.length, fingerprint: "fp-1" },
          page: snap, modes: null, tasks: [],
        }));
        return new Promise<never>(() => {});
      }
      return invoke<T>(command, args);
    };
  }, pages);
  await page.evaluate(agent => window.__navigation.open({ agent }), streamParent);

  const row = page.locator(".dsubgrp [data-native]");
  await expect(row).toContainText("2 steps");
  await row.scrollIntoViewIfNeeded();

  // Hold a touch press down while a delta updates the subagent's step count.
  const keptDuringPress = await page.evaluate(async nextPage => {
    const el = document.querySelector<HTMLElement>(".dsubgrp [data-native]")!;
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 10, pointerType: "touch" }));
    const channel = Reflect.get(window, "__follow_parent-stream") as { onmessage(msg: unknown): void };
    channel.onmessage({ kind: "delta", resumed: false, cursor: { start: 0, next: nextPage.entries.length, fingerprint: "fp-2" }, page: nextPage, modes: null, tasks: [] });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { connected: el.isConnected, text: el.textContent ?? "" };
  }, {
    ...streamBase,
    session: streamParent,
    entries: parentEntries.map((entry, index) => index === 3
      ? { ...entry, text: "Native worker [in_progress]\n[steps] 5\n[agent] self\n[session] subagent:agy:native-one" }
      : entry),
  });

  expect(keptDuringPress.connected).toBe(true);
  expect(keptDuringPress.text).toContain("2 steps");

  // Releasing via pointercancel (as on a scroll) flushes the deferred update on the next frame.
  await page.evaluate(() => {
    document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch" }));
  });
  await expect(page.locator(".dsubgrp [data-native]")).toContainText("5 steps");

  // A normal tap opens the subagent even when another delta arrives mid-press.
  await page.evaluate(nextPage => {
    const el = document.querySelector<HTMLElement>(".dsubgrp [data-native]")!;
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 10, pointerType: "touch" }));
    const channel = Reflect.get(window, "__follow_parent-stream") as { onmessage(msg: unknown): void };
    channel.onmessage({ kind: "delta", resumed: false, cursor: { start: 0, next: nextPage.entries.length, fingerprint: "fp-3" }, page: nextPage, modes: null, tasks: [] });
    return new Promise<void>(resolve => requestAnimationFrame(() => {
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 10, pointerType: "touch" }));
      el.click();
      resolve();
    }));
  }, {
    ...streamBase,
    session: streamParent,
    entries: parentEntries.map((entry, index) => index === 3
      ? { ...entry, text: "Native worker [in_progress]\n[steps] 6\n[agent] self\n[session] subagent:agy:native-one" }
      : entry),
  });
  await expect(page.locator("#agtitle")).toHaveText("Native worker");
  await expect(page.getByText("Inside native worker.")).toBeVisible();
});
