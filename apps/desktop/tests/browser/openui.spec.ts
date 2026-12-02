import { expect, test } from "@playwright/test";
import { openDesktop } from "./harness.ts";

test("openui blocks render natively in chat, follow Appearance skins, and send button and form actions", async ({ page }) => {
  await openDesktop(page);

  const openuiCode = [
    "root = Stack([head, metrics, chart, table, form, acts])",
    'head = Heading("Release readiness", "branch main")',
    "metrics = Grid([m1, m2])",
    'm1 = Stat("Tests", "418 / 419", "1 flaky", "warn")',
    'm2 = Stat("Mesh", "3 online", "0 breaks", "ok")',
    'chart = BarChart("Latency (ms)", [Bar("markdown.rs", 7.1, 4.2, "ok")])',
    'table = Table(["Crate", "Delta"], [["markdown.rs", "-41%"]])',
    'form = Form("rollout", [Select("target", "Target", ["canary", "all nodes"]), Input("tag", "Tag", "v0.14.2"), Toggle("rollback", "Auto rollback", "Revert on timeout", true)], "Start rollout")',
    'acts = Actions([Button("Re-run flaky test", @ToAssistant("Re-run the flaky test now"), "secondary")])',
  ].join("\n");

  const streamingCode = [
    "root = Stack([head, acts])",
    'head = Heading("Streaming preview", "still arriving")',
    'acts = Actions([Button("Pending action", @ToAssistant("go"), "primary")])',
  ].join("\n");

  await page.evaluate(({ ready, streaming }) => {
    window.__navigation.respond("agent_views", {
      "notice-one": {
        entries: [
          { kind: "user", text: "Check release readiness" },
          {
            kind: "agent",
            text: "Ready.",
            html: `<p>Release summary:</p><pre><code class="language-openui">${ready}</code></pre><pre><code class="language-openui-streaming">${streaming}</code></pre>`,
          },
        ],
      },
      "readonly-one": {
        session: {
          machine_id: "build-box", machine_name: "build-box", id: "readonly-one", agent: "codex",
          title: "External session", cwd: "/srv/project", status: "ended", doing: null,
          started_at: 1, last_activity: 1, external: true, question: null, assistant: false, persona: null,
        },
        entries: [
          {
            kind: "agent",
            text: "Done.",
            html: `<pre><code class="language-openui">root = Actions([Button("Locked action", @ToAssistant("locked"), "primary")])</code></pre>`,
          },
        ],
      },
    });
  }, { ready: openuiCode, streaming: streamingCode });

  await page.evaluate(() => window.__navigation.open({
    agent: {
      kind: "agent", machine_id: "build-box", machine_name: "build-box", id: "notice-one", agent: "codex",
      title: "Release session", cwd: "/srv/project", status: "idle", doing: null, started_at: 1, last_activity: 1, external: false,
    },
  }));

  const readyBlock = page.locator('.oui-block[data-openui="ready"]');
  const streamingBlock = page.locator('.oui-block[data-openui="streaming"]');
  await expect(readyBlock).toBeVisible();
  await expect(readyBlock).toContainText("Release readiness");
  await expect(readyBlock).toContainText("418 / 419");
  await expect(readyBlock).toContainText("markdown.rs");

  // Streaming block renders progressively while disabling its actions.
  await expect(streamingBlock).toContainText("Streaming preview");
  await expect(streamingBlock.getByRole("button", { name: "Pending action" })).toBeDisabled();

  // Switching Appearance skin updates the OpenUI component colors immediately,
  // and tables span the full container width rather than inheriting markdown's centered max-content rule.
  const stat = readyBlock.locator(".oui-stat").first();
  const darkFg = await stat.evaluate(el => getComputedStyle(el).color);
  await page.evaluate(() => document.documentElement.setAttribute("data-skin", "paper"));
  const lightFg = await stat.evaluate(el => getComputedStyle(el).color);
  expect(lightFg).not.toEqual(darkFg);
  await page.evaluate(() => document.documentElement.removeAttribute("data-skin"));

  const [wrapW, tableW] = await readyBlock.evaluate(el => {
    const wrap = el.querySelector(".oui-table-wrap");
    const tbl = el.querySelector(".oui-table");
    return [wrap?.getBoundingClientRect().width ?? 0, tbl?.getBoundingClientRect().width ?? 0];
  });
  expect(tableW).toBeGreaterThan(wrapW * 0.9);

  // Picker dropdown opens, Escape closes it without leaving the session, and selecting updates the value.
  const picker = readyBlock.getByRole("button", { name: /Target/ });
  await picker.click();
  await expect(page.getByRole("menuitemradio", { name: "all nodes" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitemradio", { name: "all nodes" })).toBeHidden();
  await expect(readyBlock).toBeVisible();

  await picker.click();
  await page.getByRole("menuitemradio", { name: "all nodes" }).click();

  // Button action sends prompt via agent_send.
  await readyBlock.getByRole("button", { name: "Re-run flaky test" }).click();
  await expect(readyBlock).toContainText("Sent to session");

  // Form submission sends structured values via agent_send.
  await readyBlock.getByLabel("Tag").fill("v0.14.3");
  await readyBlock.getByRole("switch", { name: "Auto rollback" }).click();
  await readyBlock.getByRole("button", { name: "Start rollout" }).click();

  await expect.poll(() => page.evaluate(() =>
    window.__navigation.calls()
      .filter(call => call.command === "agent_steer")
      .map(call => JSON.stringify(call.args)),
  )).toEqual(expect.arrayContaining([
    expect.stringContaining("Re-run the flaky test now"),
    expect.stringContaining("Form rollout:\\n- target: all nodes\\n- tag: v0.14.3\\n- rollback: no"),
  ]));

  // Source toggle shows raw OpenUI Lang and toggles back.
  await readyBlock.getByRole("button", { name: "Source" }).click();
  await expect(readyBlock.locator(".oui-source")).toContainText("root = Stack");
  await readyBlock.getByRole("button", { name: "View UI" }).click();
  await expect(readyBlock).toContainText("Release readiness");

  // Read-only external session disables interactive buttons.
  await page.evaluate(() => window.__navigation.open({
    agent: {
      kind: "agent", machine_id: "build-box", machine_name: "build-box", id: "readonly-one", agent: "codex",
      title: "External session", cwd: "/srv/project", status: "ended", doing: null, started_at: 1, last_activity: 1, external: true,
    },
  }));
  await expect(page.getByRole("button", { name: "Locked action" })).toBeDisabled();
});
