import type { ViewName } from "../stores/center/state.ts";
import { commandKey, WINDOWS } from "./platform.ts";

const VOICE_CHATS = [1, 2, 3, 4, 5] as const;
type VoiceChat = (typeof VOICE_CHATS)[number];

type WindowCommand =
  | { kind: "history"; forward: boolean }
  | { kind: "close" }
  | { kind: "voice-chat"; n: VoiceChat }
  | { kind: "project-window"; project: string }
  | { kind: "palette" | "settings" | "shortcuts" | "sidebar" | "assistant" | "new-agent" | "project-terminal" };

export interface WindowKeyContext {
  page: ViewName | null;
  project: string | null;
  /// The window shows a project or a chat alone.
  alone: boolean;
  /// The voice overlay shows, which takes ⌘1 to ⌘5.
  voice: boolean;
}

type WindowKeyEvent = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">;

/** Resolve window commands in priority order; pane commands stay with the pane. */
export function windowCommand(event: WindowKeyEvent, at: WindowKeyContext, windows = WINDOWS): WindowCommand | null {
  if (!commandKey(event, windows)) return null;
  const key = event.key.toLowerCase();
  if ((key === "[" || key === "]") && !event.shiftKey) return { kind: "history", forward: key === "]" };
  const chat = VOICE_CHATS.find(n => String(n) === key);
  if (at.voice && chat && !event.shiftKey && !event.altKey) return { kind: "voice-chat", n: chat };
  if (key === "w" && !event.shiftKey) return { kind: "close" };
  if (key === "n" && event.shiftKey && at.page === "projects" && at.project && !at.alone) return { kind: "project-window", project: at.project };

  if (key === "k") return { kind: "palette" };
  if (key === ",") return { kind: "settings" };
  if (key === "/") return { kind: "shortcuts" };
  if (key === "e" && !event.shiftKey) return { kind: "sidebar" };
  if (key === "l" && !event.shiftKey && !at.alone) return { kind: "assistant" };
  if (key === "n" && at.page !== "pane") return { kind: "new-agent" };
  if (key === "t" && !event.shiftKey && !event.altKey && (!event.ctrlKey || windows) && !event.defaultPrevented) return { kind: "project-terminal" };
  return null;
}

/** Window-owned shortcuts: search, Settings, the shortcuts sheet, the sidebar and the Assistant. */
export function windowTakes(key: string): boolean {
  return key === "k" || key === "K" || key === "," || key === "/" || key === "e" || key === "E" || key === "l" || key === "L";
}
