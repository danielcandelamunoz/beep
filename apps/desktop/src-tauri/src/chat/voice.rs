//! Desktop live voice mode: a full-duplex speech session with OpenAI Realtime. The window
//! streams microphone PCM in and plays agent PCM out; the model reaches Beep only through
//! three assistant tools the window runs. Keys stay in this process.

use crate::store::lock;
use crate::{
    chat::dictation::decode_chunk,
    error::{DesktopError, Result},
    fleet::projects::{FleetState, desk},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use beep_proto::{
    ApiKey,
    node::mesh_state::{VoiceProvider, VoiceSettings},
};
use flashmind_llm::{
    openai_realtime::openai_realtime,
    voice::{VoiceEvent, VoiceSessionConfig, VoiceSink, VoiceTool},
};
use futures::StreamExt as _;
use serde::Serialize;
use serde_json::json;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{Manager as _, State, Window, ipc::Channel};
use tokio::time::timeout;
use uuid::Uuid;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(20);

const VOICE_INSTRUCTIONS: &str = "You are the voice of Beep, a tool for running coding agents across the user's machines and projects. Speak in short, plain sentences. Never read out code, paths, markdown or lists longer than three items.
You know nothing about the user's machines, projects, sessions or code yourself. For anything about them, call ask_assistant with the user's request in their words, and say briefly what you are doing first, like \"Let me check.\" While it works you may keep talking, but never invent results.
When ask_assistant returns a question from the assistant, ask the user, then send their answer with answer_assistant.
If the user says stop or cancel while the assistant works, call cancel_assistant.";

/// What the window hears of a voice session.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VoiceUpdate {
    Ready,
    UserSpeechStarted,
    UserText {
        text: String,
        done: bool,
    },
    #[serde(rename_all = "camelCase")]
    AgentAudio {
        pcm_base64: String,
    },
    AgentText {
        text: String,
        done: bool,
    },
    #[serde(rename_all = "camelCase")]
    ToolCall {
        call_id: String,
        name: String,
        arguments: serde_json::Value,
    },
    TurnDone,
    MissingKey {
        provider: VoiceProvider,
    },
    Error {
        message: String,
    },
    Closed,
}

impl VoiceUpdate {
    /// The update for a session event. Warnings are only logged.
    pub(crate) fn from_event(event: VoiceEvent) -> Option<Self> {
        Some(match event {
            VoiceEvent::Ready => Self::Ready,
            VoiceEvent::UserSpeechStarted => Self::UserSpeechStarted,
            VoiceEvent::UserTranscript { text, done } => Self::UserText { text, done },
            VoiceEvent::AgentAudio { pcm } => Self::AgentAudio {
                pcm_base64: STANDARD.encode(pcm),
            },
            VoiceEvent::AgentTranscript { text, done } => Self::AgentText { text, done },
            VoiceEvent::ToolCall {
                call_id,
                name,
                arguments,
            } => Self::ToolCall {
                call_id,
                name,
                arguments,
            },
            VoiceEvent::TurnDone => Self::TurnDone,
            VoiceEvent::Warning(warning) => {
                log::warn!("voice warning: {warning}");
                return None;
            }
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStarted {
    id: Uuid,
    input_rate: u32,
    output_rate: u32,
}

struct Running {
    window: String,
    sink: VoiceSink,
    task: tauri::async_runtime::JoinHandle<()>,
}

/// Active voice sessions across open windows, at most one per window. The session's event
/// task is the only thing that ends it besides `voice_stop` and a closing window.
#[derive(Default)]
pub struct Voices {
    sessions: Mutex<HashMap<Uuid, Running>>,
}

impl Voices {
    /// Starts a session for `window`, ending its others. `spawn` runs under the lock, so a task
    /// that ends at once waits in `finish` for the entry.
    fn start(
        &self,
        id: Uuid,
        window: String,
        sink: VoiceSink,
        spawn: impl FnOnce() -> tauri::async_runtime::JoinHandle<()>,
    ) {
        let mut sessions = lock(&self.sessions);
        stop_window(&mut sessions, &window);
        let task = spawn();
        sessions.insert(id, Running { window, sink, task });
    }

    /// Ends every session owned by `window`.
    pub fn clear(&self, window: &str) {
        let mut sessions = lock(&self.sessions);
        stop_window(&mut sessions, window);
    }

    fn sink(&self, id: Uuid) -> Option<VoiceSink> {
        let sessions = lock(&self.sessions);
        sessions.get(&id).map(|running| running.sink.clone())
    }

    fn take(&self, id: Uuid) -> Option<Running> {
        let mut sessions = lock(&self.sessions);
        sessions.remove(&id)
    }

    fn finish(&self, id: Uuid) {
        let mut sessions = lock(&self.sessions);
        sessions.remove(&id);
    }
}

fn stop_window(sessions: &mut HashMap<Uuid, Running>, window: &str) {
    sessions.retain(|_, running| {
        let owned = running.window == window;
        if owned {
            running.task.abort();
        }
        !owned
    });
}

#[tauri::command]
pub async fn voice_settings_get(fleet: FleetState<'_>) -> Result<VoiceSettings> {
    Ok(desk(&fleet).await?.voice())
}

#[tauri::command]
pub async fn voice_settings_save(fleet: FleetState<'_>, settings: VoiceSettings) -> Result<()> {
    Ok(desk(&fleet).await?.save_voice(&settings).await?)
}

#[tauri::command]
pub async fn voice_start(
    window: Window,
    fleet: FleetState<'_>,
    voices: State<'_, Voices>,
    on_event: Channel<VoiceUpdate>,
) -> Result<VoiceStarted> {
    let desk = desk(&fleet).await?;
    let settings = desk.voice();
    let key_for = |provider: VoiceProvider| desk.api_key_secret(api_key(provider));
    let provider = resolve_provider(&settings, |provider| key_for(provider).is_some())
        .unwrap_or(VoiceProvider::OpenAi);

    let secret = key_for(provider).filter(|_| provider == VoiceProvider::OpenAi);
    let Some(secret) = secret else {
        let message = match provider {
            VoiceProvider::OpenAi => "Add your OpenAI API key in Settings first.",
            VoiceProvider::Gemini | VoiceProvider::ElevenLabs => {
                "This voice provider is not available yet."
            }
        };
        log::warn!("voice start refused window={}: {message}", window.label());
        if key_for(provider).is_none() {
            let _ = on_event.send(VoiceUpdate::MissingKey { provider });
        }
        return Err(DesktopError::BadRequest(message.into()));
    };

    let config = VoiceSessionConfig {
        model: String::new(),
        voice: settings
            .openai_voice
            .filter(|voice| !voice.trim().is_empty()),
        instructions: VOICE_INSTRUCTIONS.to_owned(),
        tools: voice_tools(),
    };
    let session = timeout(HANDSHAKE_TIMEOUT, openai_realtime(&secret, config))
        .await
        .map_err(|_| DesktopError::TimedOut("Timed out waiting for OpenAI.".into()))?
        .map_err(|e| DesktopError::Other(e.context("Could not start voice")))?;

    let app = window.app_handle().clone();
    if app.get_webview_window(window.label()).is_none() {
        let (sink, _events) = session.split();
        let _ = sink.close().await;
        return Err(DesktopError::BadRequest("The window was closed.".into()));
    }

    let id = Uuid::new_v4();
    let started = VoiceStarted {
        id,
        input_rate: session.input_rate(),
        output_rate: session.output_rate(),
    };
    let (sink, mut events) = session.split();
    let label = window.label().to_owned();
    log::info!("voice started id={id} window={label} provider={provider}");

    voices.start(id, label, sink, || {
        tauri::async_runtime::spawn(async move {
            let mut failed = false;
            while let Some(event) = events.next().await {
                match event {
                    Ok(event) => {
                        let Some(update) = VoiceUpdate::from_event(event) else {
                            continue;
                        };
                        if on_event.send(update).is_err() {
                            log::info!("voice window gone id={id}");
                            break;
                        }
                    }
                    Err(e) => {
                        log::warn!("voice failed id={id}: {e:#}");
                        let _ = on_event.send(VoiceUpdate::Error {
                            message: format!("{e:#}"),
                        });
                        failed = true;
                        break;
                    }
                }
            }
            if !failed {
                log::info!("voice closed id={id}");
            }
            let _ = on_event.send(VoiceUpdate::Closed);
            app.state::<Voices>().finish(id);
        })
    });

    Ok(started)
}

#[tauri::command]
pub async fn voice_audio(voices: State<'_, Voices>, id: Uuid, pcm_base64: String) -> Result<()> {
    let Some(bytes) = decode_chunk(&pcm_base64)? else {
        return Ok(());
    };

    if let Some(sink) = voices.sink(id) {
        let _ = sink.send_audio(bytes).await;
    }

    Ok(())
}

#[tauri::command]
pub async fn voice_tool_result(
    voices: State<'_, Voices>,
    id: Uuid,
    call_id: String,
    output: String,
) -> Result<()> {
    if let Some(sink) = voices.sink(id) {
        let _ = sink.tool_result(call_id, output).await;
    }

    Ok(())
}

#[tauri::command]
pub async fn voice_interrupted(voices: State<'_, Voices>, id: Uuid, played_ms: u32) -> Result<()> {
    if let Some(sink) = voices.sink(id) {
        let _ = sink.interrupted(played_ms).await;
    }

    Ok(())
}

#[tauri::command]
pub async fn voice_stop(voices: State<'_, Voices>, id: Uuid) -> Result<()> {
    if let Some(running) = voices.take(id) {
        let _ = running.sink.close().await;
        // The event task ends when the provider task closes the stream; abort covers a stuck close.
        running.task.abort();
    }

    Ok(())
}

fn api_key(provider: VoiceProvider) -> ApiKey {
    match provider {
        VoiceProvider::OpenAi => ApiKey::OpenAi,
        VoiceProvider::Gemini => ApiKey::Gemini,
        VoiceProvider::ElevenLabs => ApiKey::ElevenLabs,
    }
}

/// The saved provider, else the first with a key, else `None`.
pub(crate) fn resolve_provider(
    settings: &VoiceSettings,
    has_key: impl Fn(VoiceProvider) -> bool,
) -> Option<VoiceProvider> {
    settings.provider.or_else(|| {
        [
            VoiceProvider::OpenAi,
            VoiceProvider::Gemini,
            VoiceProvider::ElevenLabs,
        ]
        .into_iter()
        .find(|provider| has_key(*provider))
    })
}

pub(crate) fn voice_tools() -> Vec<VoiceTool> {
    let text = |name: &str, description: &str, field: &str, field_description: &str| VoiceTool {
        name: name.to_owned(),
        description: description.to_owned(),
        parameters: json!({
            "type": "object",
            "properties": { field: { "type": "string", "description": field_description } },
            "required": [field],
        }),
    };

    vec![
        text(
            "ask_assistant",
            "Send the user's request to the Beep assistant, which can see their machines, projects and sessions.",
            "request",
            "What the user asked, in their words.",
        ),
        text(
            "answer_assistant",
            "Send the user's answer to a question the assistant asked.",
            "answer",
            "What the user answered, in their words.",
        ),
        VoiceTool {
            name: "cancel_assistant".to_owned(),
            description: "Stop the assistant's current work.".to_owned(),
            parameters: json!({ "type": "object", "properties": {} }),
        },
    ]
}

#[cfg(test)]
#[path = "../tests/chat_voice.rs"]
mod tests;
