// Settings, Voice: the live voice provider and voices, saved with the mesh settings.
import { invoke } from "../../ui/tauri.ts";
import type { VoiceProvider } from "../voice/voice-state.ts";

/// The saved choices (`settings/voice`). A null field is left to the app.
export interface VoiceSettings {
  provider: VoiceProvider | null;
  openai_voice: string | null;
  gemini_model: string | null;
  gemini_voice: string | null;
  elevenlabs_agent: string | null;
  elevenlabs_voice: string | null;
}

export interface VoiceModel { id: string; name: string }
export interface ElevenLabsVoice { id: string; name: string; previewUrl: string | null }

export const VOICE_PROVIDERS: readonly { id: VoiceProvider; name: string }[] = [
  { id: "openai", name: "OpenAI" },
  { id: "gemini", name: "Gemini" },
  { id: "elevenlabs", name: "ElevenLabs" },
];

/// The Realtime API's voices.
export const OPENAI_VOICES: readonly string[] = ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"];

/// The Gemini Live prebuilt voices.
export const GEMINI_VOICES: readonly string[] = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe",
  "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
  "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const provider = (value: unknown): VoiceProvider | null => VOICE_PROVIDERS.find(p => p.id === value)?.id ?? null;

export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const r = isRecord(raw) ? raw : {};
  return {
    provider: provider(r.provider), openai_voice: text(r.openai_voice), gemini_model: text(r.gemini_model),
    gemini_voice: text(r.gemini_voice), elevenlabs_agent: text(r.elevenlabs_agent), elevenlabs_voice: text(r.elevenlabs_voice),
  };
}

function list<T>(raw: unknown, row: (item: Record<string, unknown>) => T | null): T[] {
  return Array.isArray(raw) ? raw.flatMap(item => (isRecord(item) ? row(item) ?? [] : [])) : [];
}

export async function loadVoice(): Promise<VoiceSettings> {
  return parseVoiceSettings(await invoke<unknown>("voice_settings_get"));
}

export async function saveVoice(settings: VoiceSettings): Promise<void> {
  await invoke("voice_settings_save", { settings });
}

/// The providers with a readable API key saved.
export async function loadVoiceKeys(): Promise<ReadonlySet<VoiceProvider>> {
  const raw = await invoke<unknown>("list_credentials");
  const keys = list(raw, c => (c.kind === "api_key" && !c.unreadable ? provider(c.provider) : null));
  return new Set(keys);
}

export async function loadGeminiModels(): Promise<VoiceModel[]> {
  return list(await invoke<unknown>("voice_gemini_models"), m => (typeof m.id === "string" && typeof m.name === "string" ? { id: m.id, name: m.name } : null));
}

export async function loadElevenLabsVoices(): Promise<ElevenLabsVoice[]> {
  return list(await invoke<unknown>("voice_elevenlabs_voices"), v => (typeof v.id === "string" && typeof v.name === "string" ? { id: v.id, name: v.name, previewUrl: text(v.previewUrl) } : null));
}

/// Creates the "Beep voice" agent in the user's ElevenLabs account; the app saves its id.
export async function createVoiceAgent(): Promise<string> {
  const id = await invoke<unknown>("voice_create_agent");
  if (typeof id !== "string") throw new Error("ElevenLabs sent no agent id.");
  return id;
}

/// The provider a session uses: the saved one, else the first with a key.
export function effectiveProvider(settings: VoiceSettings, keys: ReadonlySet<VoiceProvider>): VoiceProvider | null {
  return settings.provider ?? VOICE_PROVIDERS.find(p => keys.has(p.id))?.id ?? null;
}
