// The voice window: the card, and the voice session it owns. Entry: this file (dist/voice.js).
import "../../ui/window-defaults.ts";
import { followSkin } from "../../ui/skin.ts";
import { createRoot } from "react-dom/client";
import { VoiceCard } from "../../parts/voice/voice-card.tsx";
import { voice } from "../../parts/voice/voice.ts";
import { isVoiceChat } from "../../stores/voice/voice-state.ts";
import { listen } from "../../ui/tauri.ts";

followSkin();
const root = document.getElementById("voice");
if (root) createRoot(root).render(<VoiceCard />);
void listen<unknown>("voice-pick", ({ payload }) => { if (isVoiceChat(payload)) voice.pickChat(payload); });
void voice.open();
