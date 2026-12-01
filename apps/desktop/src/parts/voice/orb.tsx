// The voice mound: the dictation animation, still while idle or muted. While a session runs it
// swells with what is heard (the microphone) or said (the speaker), and rests at a low level while
// it connects or thinks. It draws from requestAnimationFrame, never through React state.
import { useEffect, useRef } from "react";
import { onShownChange, pageShown } from "../../ui/active.ts";
import { CELL_W, drawMound, micEnergy, MOUND_COLS_MAX, themeColors } from "../../ui/mound.ts";
import { voice } from "./voice.ts";
import type { VoicePhase } from "../../stores/voice/voice-state.ts";

type OrbState = VoicePhase["kind"];

/// The level of the mound while the session thinks, as in dictation.
const THINKING = 0.16;
/// The level of the still frame under Reduce Motion.
const STILL = 0.3;

export function Orb({ state, muted }: { state: OrbState; muted: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Kept across state changes, so the mound eases from where it was.
  const kept = useRef(0);
  const live = (state === "listening" && !muted) || state === "speaking";
  const shown = live || state === "thinking" || state === "connecting";

  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!node || !ctx) return;

    const box = node.parentElement ?? node;
    const colors = themeColors(box);
    const rgba = (a: number) => `rgba(${colors.fg[0]}, ${colors.fg[1]}, ${colors.fg[2]}, ${a.toFixed(3)})`;
    let width = 0, height = 0;

    const paint = (now: number, level: number) => {
      // Layout size, so the overlay's pop-in scale does not stretch the canvas.
      const dpr = window.devicePixelRatio || 1;
      width = node.clientWidth;
      height = node.clientHeight;
      if (node.width !== width * dpr || node.height !== height * dpr) { node.width = width * dpr; node.height = height * dpr; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (level <= 0.015) return;
      const cols = Math.min(MOUND_COLS_MAX, Math.max(20, Math.floor((width - 16) / CELL_W)));
      drawMound(ctx, now, level, { cols, centerX: width * 0.5, baseY: height - 5 }, colors.mono, rgba);
    };

    // Nothing to show: a muted or idle session leaves the canvas empty.
    if (!shown) {
      kept.current = 0;
      paint(0, 0);
      return;
    }

    // Reduce Motion keeps one finished frame.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      paint(0, state === "speaking" || live ? STILL : THINKING);
      return;
    }

    let frame = 0;
    let energy = kept.current;

    const tick = (now: number) => {
      frame = 0;
      const { mic, out } = voice.levels();
      const target = live ? micEnergy(state === "speaking" ? out : mic) : THINKING;
      // Rises fast and falls slowly, so speech reads as a swell.
      energy += (target - energy) * (target > energy ? 0.24 : 0.09);
      paint(now, live ? Math.max(0.15, energy) : energy);
      frame = requestAnimationFrame(tick);
    };

    const run = () => { if (!frame && pageShown()) frame = requestAnimationFrame(tick); };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    const off = onShownChange(visible => (visible ? run() : stop()));
    run();

    return () => {
      off();
      stop();
      kept.current = energy;
    };
  }, [shown, live, state]);

  if (state === "missing_key" || state === "error") return null;

  return <div className="vo-orb" data-state={state} aria-hidden="true"><canvas ref={canvas} className="vo-canvas" /></div>;
}
