use super::*;
use crate::chat::local_dictation::{
    AudioStats, LocalModelId, ModelPaths, installed_model_path, next_audio, pcm16_to_f32,
    split_stream_words,
};
use futures::SinkExt as _;
use hyper::{Request, body::Incoming as IncomingBody, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use std::{convert::Infallible, net::Ipv4Addr, sync::Arc};
use tempfile::tempdir;
use tokio::net::TcpListener;
use yawc::{Frame, UpgradeFut, WebSocket};

fn urls_for(base: &Url) -> Urls {
    Urls {
        elevenlabs: base.clone(),
        mistral: base.clone(),
    }
}

#[test]
fn resolves_live_models_local_preference_and_legacy_openrouter_fallback() {
    let (local_auto, _) = resolve_model(
        None,
        |id| (id == LocalModelId::Nemotron35Asr).then(|| PathBuf::from("/tmp/nemotron.gguf")),
        |provider| (provider == ApiKey::ElevenLabs).then(|| SecretString::from("el-key")),
    )
    .expect("automatic prefers an installed local model");
    assert_eq!(
        local_auto,
        Target::Local {
            model: LocalModelId::Nemotron35Asr,
        }
    );

    let (legacy, _) = resolve_model(
        Some("openrouter:openai/whisper-large-v3-turbo"),
        |_| None,
        |provider| (provider == ApiKey::Mistral).then(|| SecretString::from("ms-key")),
    )
    .expect("legacy OpenRouter setting falls back to Automatic live model");
    assert_eq!(
        legacy,
        Target::Mistral {
            model: "voxtral-mini-transcribe-realtime-3-0".into(),
        }
    );

    let missing_local = resolve_model(Some("local:parakeet-unified"), |_| None, |_| None);
    assert!(
        missing_local
            .err()
            .is_some_and(|e| e.to_string().contains("Download Parakeet Unified")),
        "missing local model explains how to download it"
    );

    let (eleven, _) = resolve_model(
        Some("elevenlabs:scribe_v3_live"),
        |_| None,
        |provider| (provider == ApiKey::ElevenLabs).then(|| SecretString::from("el-key")),
    )
    .expect("uses explicit ElevenLabs model");
    assert_eq!(
        eleven,
        Target::ElevenLabs {
            model: "scribe_v3_live".into(),
        }
    );

    let missing_cloud = resolve_model(Some("elevenlabs:scribe_v3_live"), |_| None, |_| None);
    assert!(
        missing_cloud.is_err(),
        "refuses cloud model when its provider key is missing"
    );
}

#[test]
fn stream_word_splitting_and_pcm_conversion_preserve_boundaries() {
    assert_eq!(
        split_stream_words("Book a ", "quiet table"),
        ("Book a".into(), "quiet table".into())
    );
    assert_eq!(
        split_stream_words("Book a un", "believable table"),
        ("Book a".into(), "unbelievable table".into())
    );
    assert_eq!(
        split_stream_words("un", "believable"),
        (String::new(), "unbelievable".into())
    );
    assert_eq!(
        split_stream_words("Finished sentence.", ""),
        ("Finished sentence.".into(), String::new())
    );

    let mut samples = Vec::new();
    pcm16_to_f32(&[0, 0x40, 0, 0x80], &mut samples);
    assert_eq!(samples, vec![0.5, -1.0]);

    let mut stats = AudioStats::default();
    assert!(
        next_audio(
            Some(AudioCommand::Append(Bytes::from_static(&[0, 0, 0, 0]))),
            &mut stats
        )
        .is_some()
    );
    assert_eq!(
        stats,
        AudioStats {
            chunks: 1,
            bytes: 4,
            peak: 0
        }
    );
    assert!(
        next_audio(
            Some(AudioCommand::Append(Bytes::from_static(&[0, 0x80, 5, 0]))),
            &mut stats
        )
        .is_some()
    );
    assert_eq!(
        stats,
        AudioStats {
            chunks: 2,
            bytes: 8,
            peak: 32_768
        }
    );
    assert!(next_audio(Some(AudioCommand::Stop), &mut stats).is_none());

    assert_eq!(
        Target::Local {
            model: LocalModelId::ParakeetUnified
        }
        .to_string(),
        "local:parakeet-unified"
    );
    assert_eq!(
        Target::ElevenLabs {
            model: "scribe_v3_live".into()
        }
        .to_string(),
        "elevenlabs:scribe_v3_live"
    );
}

#[test]
fn missing_or_wrong_size_files_never_count_as_installed() {
    let own = tempdir().unwrap();
    let hex = tempdir().unwrap();
    std::fs::write(
        hex.path().join(LocalModelId::ParakeetUnified.filename()),
        b"truncated",
    )
    .unwrap();
    let paths = ModelPaths {
        own_dir: own.path().to_path_buf(),
        hex_dir: Some(hex.path().to_path_buf()),
    };
    assert_eq!(
        installed_model_path(&paths, LocalModelId::ParakeetUnified),
        None
    );
}

#[tokio::test]
async fn elevenlabs_realtime_streams_partial_and_committed_transcripts() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let service = service_fn(|mut req: Request<IncomingBody>| async move {
            assert_eq!(req.uri().path(), "/v1/speech-to-text/realtime");
            assert_eq!(
                req.headers()
                    .get("xi-api-key")
                    .and_then(|v| v.to_str().ok()),
                Some("el-secret")
            );
            let (response, upgrade): (_, UpgradeFut) = WebSocket::upgrade(&mut req).unwrap();
            tokio::spawn(async move {
                let mut ws = upgrade.await.unwrap();
                ws.send(Frame::text(
                    r#"{"message_type":"session_started","session_id":"s1","config":{}}"#,
                ))
                .await
                .unwrap();

                let first = ws.next_frame().await.unwrap();
                let body: Value = serde_json::from_str(first.as_str()).unwrap();
                assert_eq!(body["message_type"], "input_audio_chunk");
                assert_eq!(body["commit"], false);

                ws.send(Frame::text(
                    r#"{"message_type":"partial_transcript","text":"Book a quiet"}"#,
                ))
                .await
                .unwrap();
                ws.send(Frame::text(
                    r#"{"message_type":"committed_transcript","text":"Book a quiet table"}"#,
                ))
                .await
                .unwrap();

                let stop = ws.next_frame().await.unwrap();
                let stop_body: Value = serde_json::from_str(stop.as_str()).unwrap();
                assert_eq!(stop_body["commit"], true);
                ws.send(Frame::text(
                    r#"{"message_type":"insufficient_audio_activity","error":"none"}"#,
                ))
                .await
                .unwrap();
            });
            Ok::<_, Infallible>(response)
        });
        let _ = http1::Builder::new()
            .serve_connection(TokioIo::new(stream), service)
            .with_upgrades()
            .await;
    });

    let base = Url::parse(&format!("http://{addr}/")).unwrap();
    let (tx, rx) = mpsc::channel(8);
    tx.send(AudioCommand::Append(Bytes::from_static(&[1, 0, 2, 0])))
        .await
        .unwrap();
    tx.send(AudioCommand::Stop).await.unwrap();

    let mut events = Vec::new();
    run_dictation(
        Uuid::new_v4(),
        Target::ElevenLabs {
            model: "scribe_v3_live".into(),
        },
        Credential::ApiKey(SecretString::from("el-secret")),
        Arc::default(),
        rx,
        |event| events.push(event),
        urls_for(&base),
    )
    .await;

    server.await.unwrap();
    assert!(events.contains(&DictationEvent::Ready));
    assert!(events.contains(&DictationEvent::Transcript {
        committed: String::new(),
        partial: "Book a quiet".into(),
    }));
    assert!(events.contains(&DictationEvent::Transcript {
        committed: "Book a quiet table".into(),
        partial: String::new(),
    }));
    assert_eq!(
        events.last(),
        Some(&DictationEvent::Done {
            nothing_heard: false
        })
    );
}

#[tokio::test]
async fn starting_in_a_window_stops_its_other_sessions() {
    let dictations = Dictations::default();
    let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
    let (audio, _rx) = mpsc::channel(1);
    let idle = || tauri::async_runtime::spawn(std::future::pending());
    dictations.start(first, "main".into(), audio.clone(), idle);
    dictations.start(second, "other".into(), audio.clone(), idle);
    dictations.start(Uuid::new_v4(), "main".into(), audio, idle);

    let sessions = lock(&dictations.sessions);
    assert_eq!(sessions.len(), 2);
    assert!(!sessions.contains_key(&first));
    assert!(sessions.contains_key(&second));
}

#[tokio::test]
async fn pure_zero_pcm_reports_muted_or_unavailable_microphone_instead_of_nothing_heard() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let service = service_fn(|mut req: Request<IncomingBody>| async move {
            let (response, upgrade): (_, UpgradeFut) = WebSocket::upgrade(&mut req).unwrap();
            tokio::spawn(async move {
                let mut ws = upgrade.await.unwrap();
                ws.send(Frame::text(
                    r#"{"message_type":"session_started","session_id":"s2","config":{}}"#,
                ))
                .await
                .unwrap();
                let _audio = ws.next_frame().await.unwrap();
                let _stop = ws.next_frame().await.unwrap();
                ws.send(Frame::text(
                    r#"{"message_type":"insufficient_audio_activity","error":"none"}"#,
                ))
                .await
                .unwrap();
            });
            Ok::<_, Infallible>(response)
        });
        let _ = http1::Builder::new()
            .serve_connection(TokioIo::new(stream), service)
            .with_upgrades()
            .await;
    });

    let base = Url::parse(&format!("http://{addr}/")).unwrap();
    let (tx, rx) = mpsc::channel(8);
    tx.send(AudioCommand::Append(Bytes::from_static(&[0, 0, 0, 0])))
        .await
        .unwrap();
    tx.send(AudioCommand::Stop).await.unwrap();

    let mut events = Vec::new();
    run_dictation(
        Uuid::new_v4(),
        Target::ElevenLabs {
            model: "scribe_v3_live".into(),
        },
        Credential::ApiKey(SecretString::from("el-secret")),
        Arc::default(),
        rx,
        |event| events.push(event),
        urls_for(&base),
    )
    .await;

    server.await.unwrap();
    assert_eq!(
        events.last(),
        Some(&DictationEvent::Error {
            message: "Microphone is muted or unavailable.".into(),
        })
    );
}
