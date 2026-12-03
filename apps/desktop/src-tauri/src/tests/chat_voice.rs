use super::*;
use beep_proto::node::mesh_state::VoiceSettings;
use serde_json::json;

fn saved(provider: Option<VoiceProvider>) -> VoiceSettings {
    VoiceSettings {
        provider,
        ..VoiceSettings::default()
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
