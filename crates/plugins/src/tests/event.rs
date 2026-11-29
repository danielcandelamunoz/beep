use serde_json::{Value, json};

use super::*;
use crate::topic::{Publication, Topic};

fn plugin() -> PluginId {
    "notes-one".parse().unwrap()
}

fn event(id: u64, action: Action) -> UiEvent {
    UiEvent {
        plugin: plugin(),
        id: CallbackId::from(id),
        action,
    }
}

fn text(id: u64, value: &str) -> UiEvent {
    event(
        id,
        Action::Text {
            value: value.to_owned(),
        },
    )
}

fn topic(name: &str, key: Option<&str>, machine: Option<&str>) -> Topic {
    Topic {
        name: name.to_owned(),
        key: key.map(str::to_owned),
        machine: machine.map(str::to_owned),
    }
}

fn delivery(topic: Topic, machine: Option<&str>, data: Value) -> Delivery {
    Delivery::new(&Publication {
        topic,
        machine: machine.map(str::to_owned),
        data,
    })
    .unwrap()
}

#[test]
fn actions_read_the_page_shape_and_become_arguments() {
    let press: Action = serde_json::from_str(r#"{"kind":"press"}"#).unwrap();
    let toggle: Action = serde_json::from_str(r#"{"kind":"toggle","value":true}"#).unwrap();
    let typed: Action = serde_json::from_str(r#"{"kind":"text","value":"a \"b\""}"#).unwrap();

    assert_eq!(press.argument(), "null");
    assert_eq!(toggle.argument(), "true");
    assert_eq!(typed.argument(), r#""a \"b\"""#);
    assert!(serde_json::from_str::<Action>(r#"{"kind":"drag"}"#).is_err());
}

#[test]
fn text_is_limited_to_four_kilobytes() {
    let fits = Action::Text {
        value: "x".repeat(MAX_TEXT_BYTES),
    };
    let over = Action::Text {
        value: "x".repeat(MAX_TEXT_BYTES + 1),
    };

    assert_eq!(fits.check(), Ok(()));
    assert_eq!(over.check(), Err(EventError::TooLong(MAX_TEXT_BYTES + 1)));
}

#[test]
fn thirty_events_a_second_pass() {
    let mut limiter = Limiter::default();
    let start = Instant::now();

    for i in 0..MAX_EVENTS_PER_SECOND {
        assert!(
            limiter.allow(start + Duration::from_millis(i as u64)),
            "{i}"
        );
    }
    assert!(!limiter.allow(start + Duration::from_millis(500)));
    assert!(!limiter.allow(start + Duration::from_millis(999)));

    // A second after the first events, room opens again.
    assert!(limiter.allow(start + Duration::from_millis(1000)));
}

#[test]
fn a_text_change_replaces_the_one_before_it() {
    let mailbox = Mailbox::default();

    mailbox.push(text(1, "a"));
    mailbox.push(text(1, "ab"));
    mailbox.push(text(2, "x"));
    mailbox.push(event(3, Action::Press));
    mailbox.push(event(3, Action::Press));

    let events = mailbox.take().events;
    assert_eq!(
        events,
        [
            text(1, "ab"),
            text(2, "x"),
            event(3, Action::Press),
            event(3, Action::Press)
        ]
    );
    assert!(mailbox.take().events.is_empty());
}

#[test]
fn a_full_mailbox_drops_new_events() {
    let mailbox = Mailbox::default();

    for _ in 0..MAX_PENDING + 10 {
        mailbox.push(event(1, Action::Press));
    }

    assert_eq!(mailbox.take().events.len(), MAX_PENDING);
}

#[test]
fn the_latest_instances_wait_for_the_thread() {
    let mailbox = Mailbox::default();
    assert!(mailbox.take().instances.is_none());

    mailbox.set_instances(Arc::new(vec![]));

    assert!(mailbox.take().instances.is_some());
    assert!(mailbox.take().instances.is_none());
}

#[test]
fn the_mailbox_keeps_only_the_newest_of_each_stream() {
    let mailbox = Mailbox::default();
    let agent = topic("agent", Some("s1"), None);

    mailbox.deliver(delivery(agent.clone(), Some("m1"), json!(1)));
    mailbox.deliver(delivery(
        topic("ui.composer", None, None),
        None,
        json!("ui"),
    ));
    mailbox.deliver(delivery(agent.clone(), Some("m2"), json!(2)));
    mailbox.deliver(delivery(agent.clone(), Some("m1"), json!(3)));

    let taken: Vec<Value> = mailbox
        .take_deliveries()
        .iter()
        .map(|d| serde_json::from_str::<Value>(d.json()).unwrap()["data"].clone())
        .collect();
    assert_eq!(taken, [json!(3), json!("ui"), json!(2)]);
    assert!(mailbox.take_deliveries().is_empty());
}

#[test]
fn the_update_queue_is_bounded() {
    let mailbox = Mailbox::default();

    for n in 0..MAX_DELIVERIES + 10 {
        mailbox.deliver(delivery(
            topic("agents", None, None),
            Some(&format!("m{n}")),
            json!(n),
        ));
    }

    assert_eq!(mailbox.take_deliveries().len(), MAX_DELIVERIES);
}
