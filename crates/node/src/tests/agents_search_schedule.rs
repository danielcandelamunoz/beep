use super::*;
use beep_proto::node::agent::SearchSession;

fn conversation() -> Conversation {
    Conversation {
        id: "test-session".into(),
        last_activity: 10,
        metadata: SearchSession {
            agent: "codex".into(),
            cwd: "/path/to/work".into(),
            title: None,
            started_at: 1,
            managed: None,
        },
    }
}

#[tokio::test(start_paused = true)]
async fn a_session_is_read_immediately_and_again_when_it_changes() {
    let mut schedule = Schedule::default();
    let now = Instant::now();
    let mut one = conversation();

    assert_eq!(schedule.due(&one, now), Due::Now);

    schedule.indexed(conversation());
    assert_eq!(schedule.due(&one, now), Due::Current);
    one.metadata.title = Some("New title".into());
    assert_eq!(schedule.due(&one, now), Due::Now);
    one = conversation();
    one.last_activity += 1;
    assert_eq!(schedule.due(&one, now), Due::Now);
}
