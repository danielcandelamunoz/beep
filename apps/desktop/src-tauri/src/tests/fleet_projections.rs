use super::*;
use iroh::SecretKey;

fn sample_machine(seed: u8) -> EndpointId {
    SecretKey::from_bytes(&[seed; 32]).public()
}

#[test]
fn projected_orders_reads_by_when_they_began() {
    let cache = Projected::<u32, String>::new(
        Duration::from_secs(10),
        Duration::from_millis(20),
        Duration::from_secs(2),
    );
    cache.put(1, "main".into());
    let before_write = cache.begin(&1);
    let other = cache.begin(&2);

    cache.put(1, "feature".into());
    cache.put(2, "elsewhere".into());

    assert!(!cache.put_begun(1, "main".into(), before_write));
    assert_eq!(cache.peek(&1), Some("feature".into()));
    assert!(cache.put_begun(3, "new".into(), cache.begin(&3)));
    assert!(!cache.put_begun(2, "stale".into(), other));

    // Of two overlapping reads the later one wins, whichever ends first; the earlier one
    // ending last is dropped.
    let first = cache.begin(&4);
    let second = cache.begin(&4);
    assert!(cache.put_begun(4, "second".into(), second));
    assert!(!cache.put_begun(4, "first".into(), first));
    assert_eq!(cache.peek(&4), Some("second".into()));

    let first = cache.begin(&5);
    let second = cache.begin(&5);
    assert!(cache.put_begun(5, "first".into(), first));
    assert!(cache.put_begun(5, "second".into(), second));
    assert_eq!(cache.peek(&5), Some("second".into()));
}

fn found_gh() -> Value {
    use beep_proto::node::tool_update::{Available, Tool};

    Value::ToolUpdates(vec![Available {
        tool: Tool::Gh,
        version: "2.0.0".into(),
        latest: "2.1.0".into(),
    }])
}

#[test]
fn a_machine_that_pushes_its_tool_updates_is_not_asked() {
    let pushes = ToolPushes::default();
    let machine = sample_machine(1);

    assert_eq!(pushes.get(machine), None);
    assert!(pushes.heard(machine, Some(&found_gh())));

    let Some(ToolPush::Pushed(updates)) = pushes.get(machine) else {
        panic!("the list was not kept");
    };
    assert_eq!(updates.len(), 1);
    assert_eq!(updates[0].tool, Tool::Gh);
    // The same list again changes nothing.
    assert!(!pushes.heard(machine, Some(&found_gh())));
    // Before its first check ends the node says nothing is found.
    assert!(pushes.heard(machine, Some(&Value::Missing)));
    assert_eq!(pushes.get(machine), Some(ToolPush::Pushed(Vec::new())));
}

#[test]
fn a_node_that_refuses_the_topic_keeps_the_check_call() {
    let pushes = ToolPushes::default();
    let machine = sample_machine(2);

    assert!(pushes.heard(machine, None));
    assert_eq!(pushes.get(machine), Some(ToolPush::Refused));
    assert!(!pushes.heard(machine, None));
    // A node updated since pushes from then on.
    assert!(pushes.heard(machine, Some(&found_gh())));
    assert!(matches!(pushes.get(machine), Some(ToolPush::Pushed(_))));
}

#[test]
fn a_machine_that_pushes_its_terminals_is_not_asked_until_its_stream_ends() {
    let pushes = TerminalPushes::default();
    let machine = sample_machine(4);
    let shell = Task {
        id: beep_proto::node::process::TaskId(1),
        command: "zsh".into(),
        state: beep_proto::node::process::TaskState::Running,
    };

    assert!(pushes.get(machine).is_none());
    pushes.heard(
        machine,
        Some(&Value::Terminals(PtyReply::Terminals {
            terminals: vec![shell],
        })),
    );
    assert_eq!(pushes.get(machine).map(|list| list.len()), Some(1));

    // An error from a node that predates the topic, or the end of the stream, ask again.
    pushes.heard(machine, None);
    assert!(pushes.get(machine).is_none());
    pushes.heard(
        machine,
        Some(&Value::Terminals(PtyReply::Terminals {
            terminals: Vec::new(),
        })),
    );
    pushes.forget(machine);
    assert!(pushes.get(machine).is_none());
}

fn listed() -> AgentModels {
    AgentModels {
        pick: beep_proto::AgentModelPick::Listed {},
        current: None,
        models: Vec::new(),
    }
}

#[test]
fn models_are_forgotten_for_a_machine_after_a_harness_change_and_for_an_agent_after_an_account_change()
 {
    let projections = Projections::default();
    let (one, two) = (sample_machine(1), sample_machine(2));

    for (machine, agent) in [(one, "claude"), (one, "codex"), (two, "claude")] {
        projections
            .models
            .put((machine, agent.to_owned()), listed());
    }

    projections.forget_models_on(one);
    assert!(
        projections
            .models
            .peek(&(one, "claude".to_owned()))
            .is_none()
    );
    assert!(
        projections
            .models
            .peek(&(one, "codex".to_owned()))
            .is_none()
    );
    assert!(
        projections
            .models
            .peek(&(two, "claude".to_owned()))
            .is_some()
    );

    projections.models.put((one, "codex".to_owned()), listed());
    projections.forget_models_of("claude");
    assert!(
        projections
            .models
            .peek(&(two, "claude".to_owned()))
            .is_none()
    );
    assert!(
        projections
            .models
            .peek(&(one, "codex".to_owned()))
            .is_some()
    );
}
