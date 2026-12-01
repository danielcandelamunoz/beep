// Settings, Voice: the provider and voices of the live voice mode.
import { useEffect, useRef, useState } from "react";
import { openScreen } from "../../parts/center/nav.ts";
import { Button, Picker, Spinner } from "../../ui/kit.tsx";
import { SettingRow } from "./overview-view.tsx";
import {
  createVoiceAgent, effectiveProvider, GEMINI_VOICES, loadElevenLabsVoices, loadGeminiModels, loadVoice, loadVoiceKeys, OPENAI_VOICES, saveVoice, VOICE_PROVIDERS,
  type ElevenLabsVoice, type VoiceModel, type VoiceSettings,
} from "../../stores/settings/voice-settings.ts";
import type { VoiceProvider } from "../../stores/voice/voice-state.ts";

const named = (names: readonly string[]) => names.map(name => ({ id: name, label: name }));

export function VoiceView() {
  const [settings, setSettings] = useState<VoiceSettings | null>(null);
  const [keys, setKeys] = useState<ReadonlySet<VoiceProvider> | null>(null);
  const [models, setModels] = useState<VoiceModel[]>([]);
  const [voices, setVoices] = useState<ElevenLabsVoice[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const preview = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const saves = useRef<Promise<void>>(Promise.resolve());

  const alive = useRef(true);
  const fail = (e: unknown) => { if (alive.current) setError(String(e)); };

  useEffect(() => {
    alive.current = true;
    loadVoice().then(setSettings, fail);
    loadVoiceKeys().then(setKeys, fail);
    return () => { alive.current = false; preview.current?.pause(); preview.current = null; };
  }, []);

  const active = settings && keys ? effectiveProvider(settings, keys) : null;
  const keyed = active !== null && keys?.has(active) === true;

  useEffect(() => {
    if (!keyed) return;
    let cancelled = false;
    if (active === "gemini") loadGeminiModels().then(list => { if (!cancelled) setModels(list); }, e => { if (!cancelled) fail(e); });
    if (active === "elevenlabs") loadElevenLabsVoices().then(list => { if (!cancelled) setVoices(list); }, e => { if (!cancelled) fail(e); });
    return () => { cancelled = true; };
  }, [active, keyed]);

  if (!settings || !keys) return <SettingRow title="Voice" note={error || "Loading voice settings..."}><span /></SettingRow>;

  const change = (next: VoiceSettings) => {
    setSettings(next); setError("");
    // One save at a time, in order, so a slow earlier save cannot land last.
    saves.current = saves.current.then(() => saveVoice(next)).catch(fail);
  };
  const stopPreview = () => { preview.current?.pause(); preview.current = null; setPlaying(false); };
  const play = (url: string) => {
    stopPreview();
    const audio = new Audio(url);
    audio.onended = () => { if (preview.current === audio) stopPreview(); };
    preview.current = audio;
    setPlaying(true);
    audio.play().catch(e => { if (!alive.current) return; stopPreview(); fail(e); });
  };
  const create = async () => {
    setCreating(true); setError("");
    try {
      const id = await createVoiceAgent();
      if (!alive.current) return;
      // The app saved the id itself; keep it here so the next save does not wipe it, then read the rest back.
      setSettings(current => (current ? { ...current, elevenlabs_agent: id } : current));
      const saved = await loadVoice().catch(() => null);
      if (saved && alive.current) setSettings({ ...saved, elevenlabs_agent: saved.elevenlabs_agent ?? id });
    } catch (e) { fail(e); }
    if (alive.current) setCreating(false);
  };

  const label = (id: VoiceProvider) => VOICE_PROVIDERS.find(p => p.id === id)?.name ?? id;
  const failure = error ? <span className="derr" role="alert">{error}</span> : null;
  const voice = voices.find(v => v.id === settings.elevenlabs_voice) ?? null;

  return <>
    <SettingRow title="Provider" note="Who speaks and listens in voice mode" extra={failure}>
      <Picker disabled={creating} label="Provider" value={settings.provider} placeholder={active ? `${label(active)} (first with a key)` : "None"} field
        options={VOICE_PROVIDERS.map(p => ({ id: p.id, label: p.name, tag: keys.has(p.id) ? undefined : "No key" }))}
        onChange={id => change({ ...settings, provider: VOICE_PROVIDERS.find(p => p.id === id)?.id ?? null })} />
    </SettingRow>
    {active && !keyed && <SettingRow title={`No key for ${label(active)}`} note="Voice mode needs an API key for this provider">
      <Button onClick={() => openScreen({ screen: "settings", section: "creds" })}>Open Keys</Button>
    </SettingRow>}
    {active === "openai" && keyed && <SettingRow title="OpenAI voice" note="The voice that answers">
      <Picker disabled={creating} label="OpenAI voice" field value={settings.openai_voice} placeholder="Default" options={named(OPENAI_VOICES)} onChange={id => change({ ...settings, openai_voice: id })} />
    </SettingRow>}
    {active === "gemini" && keyed && <>
      <SettingRow title="Gemini model" note="A model that speaks live">
        <Picker disabled={creating} label="Gemini model" field value={settings.gemini_model} placeholder="Default" options={models.map(m => ({ id: m.id, label: m.name }))} onChange={id => change({ ...settings, gemini_model: id })} />
      </SettingRow>
      <SettingRow title="Gemini voice" note="The voice that answers">
        <Picker disabled={creating} label="Gemini voice" field value={settings.gemini_voice} placeholder="Default" options={named(GEMINI_VOICES)} onChange={id => change({ ...settings, gemini_voice: id })} />
      </SettingRow>
    </>}
    {active === "elevenlabs" && keyed && <>
      <SettingRow title="ElevenLabs voice" note="The voice that answers">
        <Picker disabled={creating} label="ElevenLabs voice" field value={settings.elevenlabs_voice} placeholder="Default" options={voices.map(v => ({ id: v.id, label: v.name }))} onChange={id => { stopPreview(); change({ ...settings, elevenlabs_voice: id }); }} />
        {voice?.previewUrl && <Button small look="quiet" aria-label={playing ? "Stop preview" : "Play preview"} onClick={() => (playing ? stopPreview() : play(voice.previewUrl ?? ""))}>{playing ? "Stop" : "Play"}</Button>}
      </SettingRow>
      <SettingRow title="Agent" note={settings.elevenlabs_agent ? "Beep voice" : 'Creates a "Beep voice" agent in your ElevenLabs account.'}>
        {creating ? <Spinner label="Creating agent" />
          : settings.elevenlabs_agent ? <span className="dmono">{settings.elevenlabs_agent}</span>
          : <Button onClick={() => void create()}>Create agent</Button>}
      </SettingRow>
    </>}
  </>;
}
