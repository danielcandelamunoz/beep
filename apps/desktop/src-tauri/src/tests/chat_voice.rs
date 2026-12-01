use super::*;
use beep_proto::node::mesh_state::VoiceSettings;
use bytes::Bytes;
use flashmind_llm::voice::VoiceEvent;
use serde_json::json;

fn saved(provider: Option<VoiceProvider>) -> VoiceSettings {
    VoiceSettings {
        provider,
        ..VoiceSettings::default()
    }
}

#[test]
fn audio_events_base64_encode_the_pcm() {
    let update = VoiceUpdate::from_event(VoiceEvent::AgentAudio {
        pcm: Bytes::from_static(&[1, 0, 2, 0]),
    });

    assert_eq!(
        update,
        Some(VoiceUpdate::AgentAudio {
            pcm_base64: STANDARD.encode([1, 0, 2, 0])
        })
    );
}

#[test]
fn transcripts_keep_done() {
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::UserTranscript {
            text: "hi".into(),
            done: false
        }),
        Some(VoiceUpdate::UserText {
            text: "hi".into(),
            done: false
        })
    );
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::AgentTranscript {
            text: "hello".into(),
            done: true
        }),
        Some(VoiceUpdate::AgentText {
            text: "hello".into(),
            done: true
        })
    );
}

#[test]
fn other_events_map_one_to_one() {
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::Ready),
        Some(VoiceUpdate::Ready)
    );
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::UserSpeechStarted),
        Some(VoiceUpdate::UserSpeechStarted)
    );
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::TurnDone),
        Some(VoiceUpdate::TurnDone)
    );
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::ToolCall {
            call_id: "c1".into(),
            name: "ask_assistant".into(),
            arguments: json!({"request": "status"}),
        }),
        Some(VoiceUpdate::ToolCall {
            call_id: "c1".into(),
            name: "ask_assistant".into(),
            arguments: json!({"request": "status"}),
        })
    );
    assert_eq!(
        VoiceUpdate::from_event(VoiceEvent::Warning("w".into())),
        None
    );
}

#[test]
fn updates_serialize_with_a_snake_case_kind() {
    let value = serde_json::to_value(VoiceUpdate::MissingKey {
        provider: VoiceProvider::ElevenLabs,
    })
    .unwrap();

    assert_eq!(
        value,
        json!({"kind": "missing_key", "provider": "elevenlabs"})
    );
    assert_eq!(
        serde_json::to_value(VoiceUpdate::UserText {
            text: "a".into(),
            done: true
        })
        .unwrap(),
        json!({"kind": "user_text", "text": "a", "done": true})
    );
}

#[test]
fn tools_are_the_assistant_trio() {
    let names: Vec<String> = voice_tools().into_iter().map(|tool| tool.name).collect();

    assert_eq!(
        names,
        ["ask_assistant", "answer_assistant", "cancel_assistant"]
    );

    for tool in voice_tools() {
        let properties = tool.parameters["properties"].as_object().unwrap();
        for (name, schema) in properties {
            assert!(
                schema["description"]
                    .as_str()
                    .is_some_and(|d| !d.is_empty()),
                "{}.{name} has no description",
                tool.name
            );
        }
    }
}

#[test]
fn saved_provider_wins() {
    let picked = resolve_provider(&saved(Some(VoiceProvider::Gemini)), |_| true);

    assert_eq!(picked, Some(VoiceProvider::Gemini));
}

#[test]
fn first_provider_with_a_key_is_the_default() {
    let picked = resolve_provider(&saved(None), |provider| provider != VoiceProvider::OpenAi);

    assert_eq!(picked, Some(VoiceProvider::Gemini));
    assert_eq!(
        resolve_provider(&saved(None), |_| true),
        Some(VoiceProvider::OpenAi)
    );
    assert_eq!(resolve_provider(&saved(None), |_| false), None);
}

#[test]
fn an_unknown_provider_reads_as_none_not_a_failure() {
    let settings: VoiceSettings = serde_json::from_value(json!({
        "provider": "future"
    }))
    .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(settings.provider, None);

    let known: VoiceSettings = serde_json::from_value(json!({"provider": "gemini"})).unwrap();
    assert_eq!(known.provider, Some(VoiceProvider::Gemini));
}

#[test]
fn providers_use_api_key_names() {
    assert_eq!(VoiceProvider::ElevenLabs.to_string(), "elevenlabs");
    assert_eq!(VoiceProvider::OpenAi.to_string(), "openai");
    assert_eq!("gemini".parse(), Ok(VoiceProvider::Gemini));
}
