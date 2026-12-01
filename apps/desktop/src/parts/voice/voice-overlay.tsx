// The voice overlay: the orb, what the session is doing, the last two lines of the talk and
// the Mute, New and End buttons. It floats at the bottom of the window while a session shows.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { placeWindowParts } from "../center/window-root.tsx";
import { openScreen } from "../center/nav.ts";
import { Button } from "../../ui/kit.tsx";
import { Icon } from "../../ui/icons.tsx";
import type { VoicePhase, VoiceProvider, VoiceView } from "../../stores/voice/voice-state.ts";
import { Orb } from "./orb.tsx";
import { voice } from "./voice.ts";

const PROVIDER_NAMES: Record<VoiceProvider, string> = { openai: "OpenAI", gemini: "Gemini", elevenlabs: "ElevenLabs" };

const useVoice = () => useSyncExternalStore(voice.subscribe, voice.view);

/// What the session is doing, in one line.
function status(phase: VoicePhase): string {
  switch (phase.kind) {
    case "connecting": return "Connecting";
    case "listening": return "Listening";
    case "thinking": return phase.tool ? `Thinking: ${phase.tool}` : "Thinking";
    case "speaking": return "Speaking";
    case "idle":
    case "missing_key":
    case "error":
      return "";
  }
}

function Body({ view }: { view: VoiceView }) {
  const { phase } = view;

  if (phase.kind === "missing_key") {
    return <>
      <p className="vo-note" role="status">{`Add an ${PROVIDER_NAMES[phase.provider]} key in Settings.`}</p>
      <div className="vo-row">
        <Button look="primary" onClick={() => { voice.close(); openScreen({ screen: "settings", section: "creds" }); }}>Open Keys</Button>
        <Button onClick={voice.close}>End</Button>
      </div>
    </>;
  }

  if (phase.kind === "error") {
    return <>
      <p className="vo-note" role="alert">{phase.message}</p>
      <div className="vo-row">
        <Button look="primary" onClick={() => void voice.open()}>Retry</Button>
        <Button onClick={voice.close}>End</Button>
      </div>
    </>;
  }

  return <>
    <p className="vo-status" aria-live="polite">{status(phase)}</p>
    <div className="vo-lines">
      {view.lines.map(line => <p key={line.id} className="vo-line" data-role={line.role} data-done={line.done}>{line.text}</p>)}
    </div>
    <div className="vo-row">
      <Button aria-pressed={view.muted} onClick={voice.toggleMute}><Icon name={view.muted ? "micOff" : "mic"} size={12} />Mute</Button>
      <Button onClick={voice.newChat}>New</Button>
      <Button danger onClick={voice.close}>End</Button>
    </div>
  </>;
}

export function VoiceOverlay() {
  const view = useVoice();
  const box = useRef<HTMLDivElement>(null);
  const kind = view.phase.kind;
  const open = kind !== "idle";

  // The first button takes focus as the overlay opens or changes its buttons.
  useEffect(() => { box.current?.querySelector("button")?.focus(); }, [kind]);
  // Closing hands focus back to the top bar's button.
  useEffect(() => {
    if (!open) return;
    return () => document.querySelector<HTMLElement>(".vo-btn")?.focus();
  }, [open]);

  if (!open) return null;

  return <div className="vo" ref={box} role="dialog" aria-label="Voice" data-phase={view.phase.kind}>
    <Orb state={view.phase.kind} muted={view.muted} />
    <Body view={view} />
  </div>;
}

/// The top bar's Voice button: opens the overlay, or ends the session it shows.
export function VoiceButton() {
  const view = useVoice();
  const on = view.phase.kind !== "idle";
  return <Button look="quiet" className="vo-btn" aria-label="Voice" aria-pressed={on} title="Voice" onClick={() => (on ? voice.close() : void voice.open())}><Icon name="voice" /></Button>;
}

/// Puts the button in the top bar and the overlay in the window.
export function mountVoice() {
  placeWindowParts({ voice: <VoiceButton />, "voice-overlay": <VoiceOverlay /> });
}
