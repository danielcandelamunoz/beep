use super::*;
use crate::agents::Parts;
use std::time::Duration;

#[tokio::test]
async fn an_update_can_wait_for_idle() {
    let dir = tempfile::tempdir().expect("a temporary folder");
    let agents = Arc::new(Agents::new(Parts::default()));
    let listening = {
        let (dir, reopen) = (dir.path().to_path_buf(), agents.reopen.clone());
        tokio_util::task::AbortOnDropHandle::new(tokio::spawn(
            async move { listen(&dir, reopen).await },
        ))
    };
    // Bound before the update asks: it waits for the socket.
    let drained = loop {
        match drain(dir.path(), Duration::from_secs(20)).await {
            Drained::NoNode if !listening.is_finished() => tokio::task::yield_now().await,
            other => break other,
        }
    };
    let Drained::Idle(held) = drained else {
        panic!("a node without sessions is idle at once");
    };
    drop(held);
}
