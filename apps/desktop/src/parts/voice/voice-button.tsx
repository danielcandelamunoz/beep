// The voice button in the command center's top bar, which opens or closes the voice window.
import { useStore } from "zustand";
import { placeWindowParts } from "../center/window-root.tsx";
import { Button } from "../../ui/kit.tsx";
import { Icon } from "../../ui/icons.tsx";
import { closeVoiceOrb, openVoiceOrb, orbShown, orbState } from "../../stores/voice/orb-state.ts";

export { orbShown };

function VoiceButton() {
  const open = useStore(orbState, s => s.open);

  return <Button look="quiet" className="vo-btn" aria-label="Voice" aria-pressed={open} title="Voice" onClick={() => void (open ? closeVoiceOrb() : openVoiceOrb(null))}><Icon name="voice" /></Button>;
}

/// Puts the button in the top bar.
export function mountVoice() {
  placeWindowParts({ voice: <VoiceButton /> });
}
