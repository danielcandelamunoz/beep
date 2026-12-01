// The voice orb: still while idle, and while a session runs its size follows the loudness of what
// is heard (the microphone) or said (the speaker). The level goes to a CSS variable from
// requestAnimationFrame, never through React state.
import { useEffect, useRef } from "react";
import { onShownChange, pageShown } from "../../ui/active.ts";
import { voice } from "./voice.ts";
import type { VoicePhase } from "../../stores/voice/voice-state.ts";

type OrbState = VoicePhase["kind"];

/// Loudness of the analyser's latest samples, 0 to 1.
function loudness(analyser: AnalyserNode, samples: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) {
    const centered = (sample - 128) / 128;
    sum += centered * centered;
  }

  return Math.min(1, Math.sqrt(sum / samples.length) * 3);
}

export function Orb({ state, muted }: { state: OrbState; muted: boolean }) {
  const orb = useRef<HTMLDivElement>(null);
  const live = state === "listening" || state === "speaking";

  useEffect(() => {
    const el = orb.current;
    if (!el || !live) return;

    const samples = new Uint8Array(new ArrayBuffer(256));
    let frame = 0;
    let level = 0;

    const tick = () => {
      const { mic, out } = voice.levels();
      const analyser = state === "speaking" ? out : muted ? null : mic;
      const target = analyser ? loudness(analyser, samples) : 0;
      // Rises fast and falls slowly, so speech reads as a swell.
      level += (target - level) * (target > level ? 0.5 : 0.12);
      el.style.setProperty("--level", level.toFixed(3));
      frame = requestAnimationFrame(tick);
    };

    const run = () => { if (!frame && pageShown()) frame = requestAnimationFrame(tick); };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    const off = onShownChange(shown => (shown ? run() : stop()));
    run();

    return () => {
      off();
      stop();
      el.style.removeProperty("--level");
    };
  }, [live, state, muted]);

  return <div ref={orb} className="vo-orb" data-state={state} aria-hidden="true"><span className="vo-core" /></div>;
}
