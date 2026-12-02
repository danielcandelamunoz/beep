// Tracks whether the floating voice window is open and which chat (if any) it is bound to.
import { createStore } from "zustand/vanilla";
import { invoke, listen } from "../../ui/tauri.ts";
import { parseVoiceTarget, type VoiceTarget } from "./voice-state.ts";

export interface OrbState {
  open: boolean;
  target: VoiceTarget | null;
}

export const orbState = createStore<OrbState>(() => ({ open: false, target: null }));

if (typeof window !== "undefined") {
  void invoke<boolean>("voice_orb_shown").then(open => orbState.setState({ open: open === true })).catch(() => {});
  void invoke<unknown>("voice_orb_target").then(raw => orbState.setState({ target: parseVoiceTarget(raw) })).catch(() => {});
  void listen<boolean>("voice-orb", ({ payload }) => orbState.setState({ open: payload === true }));
  void listen<unknown>("voice-orb-target", ({ payload }) => orbState.setState({ target: parseVoiceTarget(payload) }));
}

export const orbShown = () => orbState.getState().open;

export function openVoiceOrb(target: VoiceTarget | null) {
  return invoke("voice_orb_open", target ? { target } : undefined);
}

export function closeVoiceOrb() {
  return invoke("voice_orb_close");
}
