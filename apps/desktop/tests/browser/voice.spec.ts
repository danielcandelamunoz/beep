import { expect, test, type Page } from "@playwright/test";
import { openVoice } from "./harness.ts";

const calls = (page: Page) => page.evaluate(() => window.__navigation.calls());
const called = async (page: Page, command: string) => (await calls(page)).some(call => call.command === command);

test("a missing key shows how to add it and Open Keys goes to Settings", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "missing_key", provider: "openai" }], failure: "Add your OpenAI API key in Settings first." });
  const card = page.getByRole("dialog", { name: "Voice" });
  await expect(card.getByText("Add an OpenAI key in Settings.")).toBeVisible();
  expect(await card.ariaSnapshot()).toMatchSnapshot("voice-missing-key.txt");
  await card.getByRole("button", { name: "Open Keys" }).click();
  await expect.poll(() => called(page, "voice_orb_keys")).toBe(true);
});

test("a live session shows what is heard and End closes the window", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }, { kind: "user_text", text: "how is beep doing", done: true }], failure: null });
  const card = page.getByRole("dialog", { name: "Voice" });
  await expect(card.getByText("how is beep doing")).toBeVisible();
  await expect(card.getByText("Listening")).toBeVisible();
  expect(await card.ariaSnapshot()).toMatchSnapshot("voice-listening.txt");
  await card.getByRole("button", { name: "End" }).click();
  await expect.poll(() => called(page, "voice_stop")).toBe(true);
  await expect.poll(() => called(page, "voice_orb_close")).toBe(true);
});

test("the card drags the window, but a button does not", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }], failure: null });
  const card = page.getByRole("dialog", { name: "Voice" });
  await expect(card.getByText("Listening")).toBeVisible();

  await card.getByText("Listening").hover();
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await calls(page)).filter(call => call.command === "startDragging").length).toBe(1);

  await card.getByRole("button", { name: "Mute" }).hover();
  await page.mouse.down();
  await page.mouse.up();
  expect((await calls(page)).filter(call => call.command === "startDragging")).toHaveLength(1);
});

test("the window is sized to the card", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }, { kind: "user_text", text: "how is beep doing", done: true }], failure: null });
  const card = page.getByRole("dialog", { name: "Voice" });
  await expect(card.getByText("how is beep doing")).toBeVisible();
  const height = await card.evaluate(el => el instanceof HTMLElement ? el.offsetHeight : 0);
  await expect.poll(async () => {
    const fits = (await calls(page)).filter(call => call.command === "voice_orb_fit");
    const last = fits.at(-1)?.args.height;
    return typeof last === "number" && last >= height + 48;
  }).toBe(true);
});

test("a clean close of the session closes the window", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }, { kind: "closed" }], failure: null });
  await expect.poll(() => called(page, "voice_orb_close")).toBe(true);
});

test("a pick switches the chat the assistant tool talks to", async ({ page }) => {
  const chat = { machine_id: "build-box", agent: "codex", session: "chat-one" };
  await page.addInitScript(value => localStorage.setItem("beep.voice.chats", JSON.stringify([value])), chat);
  await openVoice(page, { events: [{ kind: "ready" }], failure: null });
  await expect(page.getByRole("dialog", { name: "Voice" }).getByText("Listening")).toBeVisible();

  await page.evaluate(() => window.__navigation.emit("voice-pick", 1));
  await page.evaluate(() => window.__voiceChannel.onmessage({ kind: "tool_call", callId: "call-1", name: "ask_assistant", arguments: { request: "how is it going" } }));
  await expect.poll(async () => (await calls(page)).some(call => call.command === "agent_view" && call.args.session === chat.session && typeof call.args.last === "number" && call.args.last > 0)).toBe(true);
});

test("a zoom change fits the window again", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }], failure: null });
  await expect.poll(async () => (await calls(page)).filter(call => call.command === "voice_orb_fit").length).toBeGreaterThan(0);
  const before = (await calls(page)).filter(call => call.command === "voice_orb_fit").length;
  await page.evaluate(() => window.__navigation.emit("zoom", 125));
  await expect.poll(async () => (await calls(page)).filter(call => call.command === "voice_orb_fit").length).toBeGreaterThan(before);
});

test("direct Beep tools run through voice_tool_run and return their result", async ({ page }) => {
  await openVoice(page, { events: [{ kind: "ready" }], failure: null }, { voice_tool_run: "2 sessions: alpha, beta" });
  await expect(page.getByRole("dialog", { name: "Voice" }).getByText("Listening")).toBeVisible();

  await page.evaluate(() => window.__voiceChannel.onmessage({ kind: "tool_call", callId: "call-direct", name: "list_sessions", arguments: { project: "alpha" } }));
  await expect.poll(async () => (await calls(page)).some(call => call.command === "voice_tool_run" && call.args.name === "list_sessions")).toBe(true);
  await expect.poll(async () => (await calls(page)).some(call => call.command === "voice_tool_result" && call.args.callId === "call-direct" && call.args.output === "2 sessions: alpha, beta")).toBe(true);
});

test("a bound chat shows its label, drives that chat, and Unlink returns to general voice", async ({ page }) => {
  const target = { machine_id: "build-box", agent: "codex", session: "chat-bound", title: "Fix login", machine_name: "build-box" };
  await openVoice(page, { events: [{ kind: "ready" }], failure: null }, { voice_orb_target: target });
  const card = page.getByRole("dialog", { name: "Voice" });
  await expect(card.getByText("Fix login · build-box")).toBeVisible();
  await expect(card.getByRole("button", { name: "Unlink" })).toBeVisible();

  await expect.poll(async () => (await calls(page)).some(call => call.command === "voice_start" && typeof call.args.target === "object")).toBe(true);
  await page.evaluate(() => window.__voiceChannel.onmessage({ kind: "tool_call", callId: "call-chat", name: "ask_assistant", arguments: { request: "run tests" } }));
  await expect.poll(async () => (await calls(page)).some(call => call.command === "agent_view" && call.args.session === "chat-bound")).toBe(true);

  await card.getByRole("button", { name: "Unlink" }).click();
  await expect.poll(async () => (await calls(page)).some(call => call.command === "voice_orb_set_target" && call.args.target === null)).toBe(true);
  await expect(card.getByRole("button", { name: "New" })).toBeVisible();
});
