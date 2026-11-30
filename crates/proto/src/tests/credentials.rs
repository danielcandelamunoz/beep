use super::*;

#[test]
fn the_apps_read_a_service_by_its_kind() {
    let cases = [
        (Service::GitHub, r#"{"kind":"github"}"#),
        (
            Service::Forgejo {
                url: "https://git.example.com/".parse().unwrap(),
            },
            r#"{"kind":"forgejo","url":"https://git.example.com"}"#,
        ),
        (
            Service::ApiKey {
                provider: ApiKey::ElevenLabs,
            },
            r#"{"kind":"api_key","provider":"elevenlabs"}"#,
        ),
    ];

    for (service, json) in cases {
        assert_eq!(serde_json::to_string(&service).unwrap(), json);
        assert_eq!(serde_json::from_str::<Service>(json).unwrap(), service);
    }
}
