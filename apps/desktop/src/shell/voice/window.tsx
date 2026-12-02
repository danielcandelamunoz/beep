// The voice window: the card, and the voice session it owns. Entry: this file (dist/voice.js).
import "../../ui/window-defaults.ts";
import { followSkin } from "../../ui/skin.ts";
import { createRoot } from "react-dom/client";
import { VoiceCard } from "../../parts/voice/voice-card.tsx";
import { voice } from "../../parts/voice/voice.ts";
import { isVoiceChat, parseVoiceTarget } from "../../stores/voice/voice-state.ts";
import { invoke, listen } from "../../ui/tauri.ts";

followSkin();
const root = document.getElementById("voice");
if (root) createRoot(root).render(<VoiceCard />);
void listen<unknown>("voice-pick", ({ payload }) => { if (isVoiceChat(payload)) voice.pickChat(payload); });
void listen<unknown>("voice-target", ({ payload }) => { voice.setTarget(parseVoiceTarget(payload), true); });
void invoke<unknown>("voice_orb_target")
  .then(raw => { const target = parseVoiceTarget(raw); if (target) voice.setTarget(target, false); }, () => {})
  .finally(() => { void voice.open(); });
