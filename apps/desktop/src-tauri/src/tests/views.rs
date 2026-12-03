use super::*;
use crate::fleet::view_signal::moving;
use serde_json::Value;

#[test]
fn failed_views_replace_values_and_successful_null_is_still_a_value() {
    let mut views = Vec::new();
    append::<Value>(
        &mut views,
        "center_home",
        Err(crate::error::DesktopError::BadRequest(
            "temporary source failure".into(),
        )),
    );
    assert_eq!(
        serde_json::to_value(&views[0]).unwrap(),
        json!({
            "command": "center_home", "args": {}, "error": "temporary source failure",
        })
    );
    let recovered = View::new("center_home", json!({}), Value::Null).unwrap();
    assert_eq!(
        serde_json::to_value(recovered).unwrap(),
        json!({
            "command": "center_home", "args": {}, "value": null,
        })
    );
}

#[test]
fn only_a_status_with_files_in_transit_is_moving() {
    use beep_proto::node::{
        events::Value,
        sync::{Progress, ProjectStatus, Reply},
    };

    let status = |progress| {
        Value::Sync(Box::new(Reply::Status {
            projects: vec![ProjectStatus {
                name: "acme/widget".into(),
                progress,
                ..ProjectStatus::default()
            }],
        }))
    };
    assert!(moving(&status(Some(Progress::default()))));
    assert!(!moving(&status(None)));
    assert!(!moving(&Value::Missing));
}

#[test]
fn each_topic_draws_on_its_own_and_once_at_a_time() {
    let mut pending = Pending::default();
    pending.topics.extend(["accounts", "home"]);
    assert_eq!(
        pending.due(),
        Due {
            topics: vec!["accounts", "home"],
            projects: false,
        }
    );

    // Home changes while both draw: it waits for its own draw, which goes again.
    pending.topics.insert("home");
    assert_eq!(pending.due(), Due::default());
    assert!(pending.again("home"));
    assert!(!pending.again("home"));

    // Accounts end later and do not draw again; Home can start at once next time.
    assert!(!pending.again("accounts"));
    pending.topics.insert("home");
    assert_eq!(pending.due().topics, ["home"]);
}

#[test]
fn view_tasks_can_start_outside_a_tokio_runtime() {
    assert!(tokio::runtime::Handle::try_current().is_err());
    let views = Views::new(tokio::sync::watch::channel(Default::default()).1);
    let (sent, received) = tokio::sync::oneshot::channel();

    views.spawn(async move {
        // Paced draws need the runtime's timer driver as well as its executor.
        tokio::time::sleep_until(tokio::time::Instant::now()).await;
        sent.send(()).unwrap();
    });

    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(5), received)
            .await
            .unwrap()
            .unwrap();
    });
}

#[test]
fn a_project_that_stops_copying_is_pushed_once_more_so_home_shows_how_it_ended() {
    let views = Views::new(tokio::sync::watch::channel(Default::default()).1);
    let set = |names: &[&str]| {
        names
            .iter()
            .map(|name| name.to_string())
            .collect::<BTreeSet<_>>()
    };

    assert_eq!(
        views.shown_unsettled(set(&["acme/widget"])),
        set(&["acme/widget"])
    );
    assert_eq!(
        views.shown_unsettled(set(&["acme/gadget"])),
        set(&["acme/gadget", "acme/widget"])
    );
    assert_eq!(views.shown_unsettled(set(&[])), set(&["acme/gadget"]));
    assert_eq!(views.shown_unsettled(set(&[])), set(&[]));
}
