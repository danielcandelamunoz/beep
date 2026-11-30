use super::*;
use crate::repo_watch::test_host::{Reply, TestHost};
use secrecy::SecretString;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Semaphore;

type Routes = HashMap<&'static str, (&'static str, &'static str)>;

/// A forge answering `routes`, by `METHOD path`, with a status line and body; 404 otherwise.
async fn forge(routes: Routes) -> TestHost {
    TestHost::start(move |seen| {
        assert_eq!(seen.header("authorization").as_deref(), Some("token tok"));
        let method = seen
            .head
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        let line = format!("{method} {}", seen.path);
        let (status, body) = routes
            .get(line.as_str())
            .copied()
            .unwrap_or(("404 Not Found", r#"{"message":"Not Found"}"#));
        Reply {
            status,
            headers: vec![("Content-Type", "application/json".to_owned())],
            body: body.to_owned(),
        }
    })
    .await
}

#[tokio::test]
async fn owners_are_the_account_and_the_organizations_it_can_create_in() {
    let host = forge(HashMap::from([
        ("GET /user", ("200 OK", r#"{"login": "octo"}"#)),
        (
            "GET /user/orgs?limit=50",
            ("200 OK", r#"[{"name": "open"}, {"name": "closed"}]"#),
        ),
        (
            "GET /users/octo/orgs/open/permissions",
            ("200 OK", r#"{"can_create_repository": true}"#),
        ),
        (
            "GET /users/octo/orgs/closed/permissions",
            ("200 OK", r#"{"can_create_repository": false}"#),
        ),
    ]))
    .await;
    let client = beep_proto::https::client().build().expect("a client");
    let calls = Arc::new(Semaphore::new(4));
    let token = SecretString::from("tok");
    let caller = Caller {
        client: &client,
        calls: &calls,
        host: "forge",
        token: &token,
    };
    let forgejo = Forge {
        api: Api::Forgejo,
        base: &host.base,
        login: None,
    };
    assert_eq!(
        owners(&caller, &forgejo).await.expect("the host answers"),
        ["octo", "open"]
    );
}

#[tokio::test]
async fn repository_rename_uses_the_host_api_and_reports_permission_failures() {
    use crate::{
        credentials::{GitHubLogin, Opened},
        imports::{
            hosts::{Hosts, rename_repository},
            repo::RepoRef,
        },
    };
    use beep_proto::Service;
    struct HostsForTest {
        client: reqwest::Client,
        calls: Arc<Semaphore>,
    }
    impl Hosts for HostsForTest {
        fn client(&self) -> anyhow::Result<reqwest::Client> {
            Ok(self.client.clone())
        }
        fn calls(&self) -> &Arc<Semaphore> {
            &self.calls
        }
    }
    for github in [true, false] {
        for status in ["200 OK", "403 Forbidden"] {
            let expected_path = if github {
                "/repos/team/old"
            } else {
                "/api/v1/repos/team/old"
            };
            let line = if github {
                "PATCH /repos/team/old"
            } else {
                "PATCH /api/v1/repos/team/old"
            };
            let host = forge([(line, (status, "{}"))].into()).await;
            let base = host.base.clone();
            let server = base.parse().unwrap();
            let hosts = HostsForTest {
                client: beep_proto::https::client().build().unwrap(),
                calls: Arc::new(Semaphore::new(2)),
            };
            let opened = Opened {
                service: if github {
                    Service::GitHub
                } else {
                    Service::Forgejo { url: server }
                },
                secret: "tok".into(),
                github: github.then(|| GitHubLogin {
                    login: "owner".into(),
                    orgs: vec!["team".into()],
                    default: true,
                }),
            };
            let servers = crate::imports::hosts::forgejo_of(std::slice::from_ref(&opened));
            let url = if github {
                "https://github.com/team/old".into()
            } else {
                format!("{base}/team/old")
            };
            let repo = RepoRef::parse(&url, &servers).unwrap();
            let result = rename_repository(
                &hosts,
                &[opened],
                &repo,
                &"team/new".parse().unwrap(),
                Some(&base),
            )
            .await;
            if status.starts_with("200") {
                assert_eq!(result.unwrap().project(), "team/new");
            } else {
                assert!(
                    result
                        .unwrap_err()
                        .to_string()
                        .contains("administration access")
                );
            }
            let calls = host.seen();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].path, expected_path);
            assert!(calls[0].head.starts_with("patch "));
        }
    }
}
