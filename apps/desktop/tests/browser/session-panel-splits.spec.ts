import { expect, test } from "@playwright/test";
import { openDesktop } from "./harness.ts";

const session = {
  kind: "agent" as const,
  machine_id: "build-box",
  machine_name: "build-box",
  id: "notice-one",
  agent: "codex",
  title: "Split panels session",
  cwd: "/srv/project",
  status: "working",
  doing: null,
  started_at: 1,
  last_activity: 1,
  external: false,
};

test("dragging tabs splits the right column vertically, docks below chat, and collapses empty panes", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.stack ?? error.message));

  await openDesktop(page, true);
  await page.evaluate(agent => window.__navigation.open({ agent }), session);

  const rightPane = page.locator("#agpane-right");
  const rightBottomPane = page.locator("#agpane-rightBottom");
  const bottomPane = page.locator("#agpane-bottom");
  await expect(rightPane).toBeVisible();
  await expect(rightBottomPane).toBeHidden();
  await expect(bottomPane).toBeHidden();

  // Drag Changes into the lower half of #agpane-right -> Files stays on top, Changes splits to bottom right.
  const changesInRight = rightPane.getByRole("tab", { name: "Changes", exact: true });
  const tabBox = await changesInRight.boundingBox();
  const rightBox = await rightPane.boundingBox();
  expect(tabBox).not.toBeNull();
  expect(rightBox).not.toBeNull();
  if (!tabBox || !rightBox) return;

  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + rightBox.height * 0.78, { steps: 10 });
  await expect(page.locator("#agdropzone")).toBeVisible();
  await expect(page.locator("#agdropzone")).toContainText("Split at bottom right");
  await page.mouse.up();

  await expect(rightPane.getByRole("tab", { name: "Files", exact: true })).toBeVisible();
  await expect(rightBottomPane).toBeVisible();
  await expect(rightBottomPane.getByRole("tab", { name: "Changes", exact: true })).toHaveAttribute("aria-selected", "true");

  const topRect = await rightPane.boundingBox();
  const botRect = await rightBottomPane.boundingBox();
  expect(topRect && botRect && topRect.y + topRect.height <= botRect.y).toBe(true);

  // Resize rightBottom via keyboard on #agdiv-rightBottom, then double-click to reset.
  const initialHeight = (await rightBottomPane.boundingBox())!.height;
  await page.locator("#agdiv-rightBottom").focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await rightBottomPane.boundingBox())?.height ?? 0).toBeGreaterThan(initialHeight);
  await page.locator("#agdiv-rightBottom").dblclick();
  await expect.poll(async () => Math.abs(((await rightBottomPane.boundingBox())?.height ?? 0) - initialHeight)).toBeLessThan(4);

  // Drag Changes over the lower half of #agconv -> docks below chat, and #agpane-rightBottom collapses.
  const changesInRBot = rightBottomPane.getByRole("tab", { name: "Changes", exact: true });
  const rbotTabBox = await changesInRBot.boundingBox();
  const convBox = await page.locator("#agconv").boundingBox();
  expect(rbotTabBox).not.toBeNull();
  expect(convBox).not.toBeNull();
  if (!rbotTabBox || !convBox) return;

  await page.mouse.move(rbotTabBox.x + rbotTabBox.width / 2, rbotTabBox.y + rbotTabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(convBox.x + convBox.width * 0.45, convBox.y + convBox.height * 0.72, { steps: 10 });
  await expect(page.locator("#agdropzone")).toContainText("Dock below conversation");
  await page.mouse.up();

  await expect(rightBottomPane).toBeHidden();
  await expect(bottomPane).toBeVisible();
  await expect(bottomPane.getByRole("tab", { name: "Changes", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(rightPane.getByRole("tab", { name: "Files", exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test("header split/merge buttons, fixed-tab context menu, Escape cancel, and tab reordering work", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await openDesktop(page, true);
  await page.evaluate(agent => window.__navigation.open({ agent }), session);

  const rightPane = page.locator("#agpane-right");
  const rightBottomPane = page.locator("#agpane-rightBottom");
  const bottomPane = page.locator("#agpane-bottom");

  // Reorder Changes before Files inside #agpane-right's tab strip.
  const filesTab = rightPane.getByRole("tab", { name: "Files", exact: true });
  const changesTab = rightPane.getByRole("tab", { name: "Changes", exact: true });
  await expect(filesTab.locator(".agtab-key")).toHaveAttribute("data-key", "⌘2");
  await expect(changesTab.locator(".agtab-key")).toHaveAttribute("data-key", "⌘3");
  const filesBox = await filesTab.boundingBox();
  const changesBox = await changesTab.boundingBox();
  expect(filesBox).not.toBeNull();
  expect(changesBox).not.toBeNull();
  if (!filesBox || !changesBox) return;

  await page.mouse.move(changesBox.x + changesBox.width / 2, changesBox.y + changesBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(filesBox.x + 2, filesBox.y + filesBox.height / 2, { steps: 8 });
  await expect(page.locator("#agtabmark")).toBeVisible();
  await page.mouse.up();

  const order = await rightPane.locator('[role="tab"]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.mtab));
  expect(order.slice(0, 2)).toEqual(["changes", "files"]);
  await expect(changesTab.locator(".agtab-key")).toHaveAttribute("data-key", "⌘2");
  await expect(filesTab.locator(".agtab-key")).toHaveAttribute("data-key", "⌘3");

  // Escape cancels an active drag without moving the tab.
  const reorderedChangesBox = await changesTab.boundingBox();
  const convBox = await page.locator("#agconv").boundingBox();
  if (!reorderedChangesBox || !convBox) return;
  await page.mouse.move(reorderedChangesBox.x + 10, reorderedChangesBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(convBox.x + convBox.width * 0.4, convBox.y + convBox.height * 0.75, { steps: 8 });
  await expect(page.locator("#agdropzone")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(bottomPane).toBeHidden();

  // Right-click fixed tab Changes -> Escape closes menu, then Split down splits to rightBottom.
  await changesTab.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Split down", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Split down", exact: true })).toHaveCount(0);

  await changesTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split down", exact: true }).click();
  await expect(rightBottomPane).toBeVisible();
  await expect(rightBottomPane.getByRole("tab", { name: "Changes", exact: true })).toBeVisible();

  // Header merge button merges rightBottom back into right.
  await rightBottomPane.locator('[data-pact="merge"]').click();
  await expect(rightBottomPane).toBeHidden();
  await expect(rightPane.getByRole("tab", { name: "Changes", exact: true })).toBeVisible();

  // Header split button splits the active tab down again.
  await rightPane.locator('[data-pact="split"]').click();
  await expect(rightBottomPane).toBeVisible();
});
