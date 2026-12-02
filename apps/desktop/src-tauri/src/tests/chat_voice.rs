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
fn tools_include_direct_beep_tools_and_assistant_trio() {
    let names: Vec<String> = voice_tools().into_iter().map(|tool| tool.name).collect();

    assert_eq!(
        names,
        [
            "list_machines",
            "list_projects",
            "list_sessions",
            "read_session",
            "list_project_threads",
            "send_to_session",
            "answer_session",
            "ask_assistant",
            "answer_assistant",
            "cancel_assistant",
        ]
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
fn elevenlabs_tool_matcher_ignores_extra_provider_fields() {
    let tool = voice_tools()
        .into_iter()
        .find(|t| t.name == "read_session")
        .unwrap();
    let remote = json!({
        "type": "client",
        "name": tool.name,
        "description": tool.description,
        "expects_response": true,
        "parameters": {
            "type": "object",
            "properties": tool.parameters["properties"],
            "additionalProperties": false,
        }
    });

    assert!(elevenlabs_tool_matches(&remote, &tool));
    assert!(!elevenlabs_tool_matches(
        &json!({ "type": "webhook", "name": tool.name, "description": tool.description }),
        &tool
    ));
}

#[test]
fn bound_chat_instructions_name_the_chat_and_route_through_ask_assistant() {
    assert_eq!(instructions_for(None), VOICE_INSTRUCTIONS);

    let target = VoiceTarget {
        machine_id: "m1".into(),
        agent: "codex".into(),
        session: "s1".into(),
        title: Some("Fix login".into()),
        machine_name: Some("build-box".into()),
    };
    let text = instructions_for(Some(&target));
    assert!(text.contains("Fix login"));
    assert!(text.contains("codex on build-box"));
    assert!(text.contains("ask_assistant"));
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

#[test]
fn each_provider_starts_with_its_own_settings() {
    let settings = VoiceSettings {
        openai_voice: Some("alloy".into()),
        gemini_model: Some("gemini-live-x".into()),
        gemini_voice: Some("Puck".into()),
        elevenlabs_agent: Some("agent_1".into()),
        elevenlabs_voice: Some("v1".into()),
        ..VoiceSettings::default()
    };

    let openai = plan_start(VoiceProvider::OpenAi, &settings).unwrap();
    assert_eq!(
        (openai.model.as_str(), openai.voice.as_deref()),
        ("", Some("alloy"))
    );

    let gemini = plan_start(VoiceProvider::Gemini, &settings).unwrap();
    assert_eq!(gemini.model, "gemini-live-x");
    assert_eq!(gemini.voice.as_deref(), Some("Puck"));
    assert_eq!(gemini.agent, None);

    let eleven = plan_start(VoiceProvider::ElevenLabs, &settings).unwrap();
    assert_eq!(eleven.agent.as_deref(), Some("agent_1"));
    assert_eq!(eleven.voice.as_deref(), Some("v1"));
}

#[test]
fn gemini_without_a_model_lets_the_client_default() {
    let plan = plan_start(VoiceProvider::Gemini, &VoiceSettings::default()).unwrap();

    assert_eq!(plan.model, "");
    assert_eq!(plan.voice, None);
}

#[test]
fn elevenlabs_needs_its_agent() {
    let blank = VoiceSettings {
        elevenlabs_agent: Some("  ".into()),
        ..VoiceSettings::default()
    };

    for settings in [VoiceSettings::default(), blank] {
        assert_eq!(
            plan_start(VoiceProvider::ElevenLabs, &settings),
            Err("Create the voice agent in Settings first.")
        );
    }
}

#[test]
fn errors_lose_the_key() {
    let secret = SecretString::from("sk-secret-123");
    let text = scrub("connect wss://x?key=sk-secret-123 failed", &secret);

    assert_eq!(text, "connect wss://x?key=[key] failed");
}

#[test]
fn a_failure_chain_loses_the_key_everywhere() {
    let secret = SecretString::from("AIza-secret-key");
    let error = anyhow::anyhow!("websocket error: wss://host/ws?key=AIza-secret-key refused")
        .context("Could not reach Gemini");

    let text = failure_text(&error, &secret);

    assert!(!text.contains("AIza-secret-key"));
    assert!(text.contains("Could not reach Gemini"));
    assert!(text.contains("?key=[key]"));
}
