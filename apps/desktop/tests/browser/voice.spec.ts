import { expect, test, type Page } from "@playwright/test";
import { openDesktop } from "./harness.ts";

/// Stands in for `voice_start`: it sends `events` on the session's channel, then answers with `reply`
/// or fails with `failure`. A microphone that plays a tone replaces the device.
async function fakeVoice(page: Page, events: unknown[], failure: string | null) {
  await page.evaluate(({ events, failure }) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext(), tone = context.createOscillator(), out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    };
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async <T>(command: string, args?: Record<string, unknown>) => {
      if (command !== "voice_start") return invoke<T>(command, args);
      const channel = args?.onEvent;
      if (typeof channel !== "object" || channel === null || !("onmessage" in channel)) throw new Error("no channel");
      await invoke(command, args);
      for (const event of events) if (typeof channel.onmessage === "function") channel.onmessage(event);
      if (failure) throw new Error(failure);
      return { id: "6f1d3b7e-6c55-4c1a-9a0e-3d2f1b0c9a11", inputRate: 24000, outputRate: 24000 } as T;
    };
  }, { events, failure });
}

test("a missing key shows how to add it and Esc closes the overlay", async ({ page }) => {
  await openDesktop(page);
  await fakeVoice(page, [{ kind: "missing_key", provider: "openai" }], "Add your OpenAI API key in Settings first.");
  await page.getByRole("button", { name: "Voice" }).click();
  const overlay = page.getByRole("dialog", { name: "Voice" });
  await expect(overlay.getByText("Add an OpenAI key in Settings.")).toBeVisible();
  expect(await overlay.ariaSnapshot()).toMatchSnapshot("voice-missing-key.txt");
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
});

test("Open Keys leaves the overlay for Settings", async ({ page }) => {
  await openDesktop(page);
  await fakeVoice(page, [{ kind: "missing_key", provider: "openai" }], "Add your OpenAI API key in Settings first.");
  await page.getByRole("button", { name: "Voice" }).click();
  const overlay = page.getByRole("dialog", { name: "Voice" });
  await overlay.getByRole("button", { name: "Open Keys" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
});

test("a live session shows what is heard", async ({ page }) => {
  await openDesktop(page);
  await fakeVoice(page, [{ kind: "ready" }, { kind: "user_text", text: "how is beep doing", done: true }], null);
  await page.getByRole("button", { name: "Voice" }).click();
  const overlay = page.getByRole("dialog", { name: "Voice" });
  await expect(overlay.getByText("how is beep doing")).toBeVisible();
  await expect(overlay.getByText("Listening")).toBeVisible();
  expect(await overlay.ariaSnapshot()).toMatchSnapshot("voice-listening.txt");
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__navigation.calls().some(call => call.command === "voice_stop"))).toBe(true);
});
