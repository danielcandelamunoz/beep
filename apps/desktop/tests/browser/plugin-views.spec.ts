import { expect, test } from "@playwright/test";
import { openDesktop } from "./harness.ts";

const DASHBOARD_STATUS = [
  {
    id: "product-dashboard",
    name: "Product board",
    version: "0.1.0",
    description: "Sample full-page dashboard.",
    permissions: ["ui.add"],
    approved: ["ui.add"],
    source: { kind: "local" },
    enabled: true,
    state: "waiting",
    style: {},
    views: [
      { id: "overview", title: "Product board", shortcut: "home" },
      { id: "hidden-panel", title: "Hidden panel", shortcut: "none" },
    ],
  },
];

const DASHBOARD_PLACEMENT = {
  plugin: "product-dashboard",
  slot: "view",
  instance: "product-dashboard:overview",
  position: { kind: "inline" },
  enter: "none",
  leave: "none",
  node: {
    kind: "openui",
    source: [
      "root = Stack([head, metrics, acts])",
      'head = Heading("Product board", "Live plugin dashboard")',
      'metrics = Grid([Stat("Shipped", "12", "+3 this week", "ok")])',
      'acts = Actions([Button("Refresh metrics", @ToAssistant("refresh"), "primary")])',
    ].join("\n"),
    onAction: 7,
  },
};

test("enabled plugin views appear as Home sidebar shortcuts and route OpenUI actions back to the plugin", async ({ page }) => {
  await openDesktop(page, true, {
    plugins_status: DASHBOARD_STATUS,
    plugins_placements: [DASHBOARD_PLACEMENT],
  });

  // Home shortcut appears in the sidebar; shortcut="none" stays out of the sidebar.
  const shortcut = page.locator("#side").getByRole("button", { name: "Product board" });
  await expect(shortcut).toBeVisible();
  await expect(page.locator("#side").getByRole("button", { name: "Hidden panel" })).toHaveCount(0);

  // Clicking the Home shortcut opens the full-page view, reports the `view` slot instance,
  // and renders the plugin's OpenUI block.
  await shortcut.click();
  const host = page.locator('[data-plugin-view="product-dashboard:overview"]');
  await expect(host).toBeVisible();
  await expect(page.getByText("Not Found")).toHaveCount(0);
  await expect(host).toContainText("Live plugin dashboard");
  await expect(host).toContainText("12");

  // Main column stays beside the sidebar, not pushed below a router Not Found node.
  const [sideBox, pageBox] = await Promise.all([
    page.locator("#side").boundingBox(),
    page.locator(".pluginview-page").boundingBox(),
  ]);
  expect(sideBox).not.toBeNull();
  expect(pageBox).not.toBeNull();
  expect(pageBox!.x).toBeGreaterThanOrEqual(sideBox!.x + sideBox!.width - 2);
  expect(pageBox!.y).toBeLessThan(120);
  expect(pageBox!.width).toBeGreaterThan(500);

  await expect.poll(() => page.evaluate(() =>
    window.__navigation.calls()
      .filter(call => call.command === "plugins_instances")
      .map(call => JSON.stringify(call.args)),
  )).toContainEqual(expect.stringContaining('"slot":"view"'));

  // Clicking an OpenUI button inside the plugin view sends a plugins_event text action.
  await host.getByRole("button", { name: "Refresh metrics" }).click();
  await expect.poll(() => page.evaluate(() =>
    window.__navigation.calls()
      .filter(call => call.command === "plugins_event")
      .map(call => call.args),
  )).toContainEqual({
    event: { plugin: "product-dashboard", id: 7, action: { kind: "text", value: "refresh" } },
  });

  // Disabling the plugin removes the Home shortcut and marks the open view unavailable.
  await page.evaluate(() => {
    window.__navigation.emit("plugins-status", [{
      id: "product-dashboard",
      name: "Product board",
      version: "0.1.0",
      description: "Sample full-page dashboard.",
      permissions: ["ui.add"],
      approved: ["ui.add"],
      source: { kind: "local" },
      enabled: false,
      state: "disabled",
      style: {},
      views: [{ id: "overview", title: "Product board", shortcut: "home" }],
    }]);
  });
  await expect(shortcut).toHaveCount(0);
  await expect(page.locator(".pluginview-page")).toContainText("View unavailable");
});
