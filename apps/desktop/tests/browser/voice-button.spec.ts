import { expect, test, type Page } from "@playwright/test";
import { openDesktop } from "./harness.ts";

const count = (page: Page, command: string) => page.evaluate(name => window.__navigation.calls().filter(call => call.command === name).length, command);

test("the Voice button opens and closes the voice window", async ({ page }) => {
  await openDesktop(page);
  const button = page.getByRole("button", { name: "Voice" });
  await button.click();
  await expect.poll(() => count(page, "voice_orb_open")).toBe(1);

  await page.evaluate(() => window.__navigation.emit("voice-orb", true));
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await button.click();
  await expect.poll(() => count(page, "voice_orb_close")).toBe(1);
});

test("with the window shown, Cmd+1 picks the first chat and Esc leaves the call alone", async ({ page }) => {
  await openDesktop(page);
  await page.evaluate(() => window.__navigation.emit("voice-orb", true));
  await expect(page.getByRole("button", { name: "Voice" })).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+1");
  await expect.poll(() => page.evaluate(() => window.__navigation.calls().find(call => call.command === "voice_orb_pick")?.args.n)).toBe(1);
  expect(await count(page, "voice_orb_close")).toBe(0);
});

test("the chat composer voice button opens voice bound to that chat and toggles closed", async ({ page }) => {
  await openDesktop(page);
  await page.getByRole("button", { name: /First notification/ }).first().click();
  const chatVoice = page.getByRole("button", { name: "Talk to this chat" });
  await expect(chatVoice).toBeVisible();
  await chatVoice.click();

  await expect.poll(() => page.evaluate(() => {
    const call = window.__navigation.calls().find(c => c.command === "voice_orb_open");
    return call?.args.target && typeof call.args.target === "object" ? (call.args.target as Record<string, unknown>).session : null;
  })).toBeTruthy();

  const target = await page.evaluate(() => window.__navigation.calls().find(c => c.command === "voice_orb_open")?.args.target);
  await page.evaluate(t => { window.__navigation.emit("voice-orb", true); window.__navigation.emit("voice-orb-target", t); }, target);
  const stopVoice = page.getByRole("button", { name: "Stop voice for this chat" });
  await expect(stopVoice).toHaveAttribute("aria-pressed", "true");
  await stopVoice.click();
  await expect.poll(() => count(page, "voice_orb_close")).toBe(1);
});
