//! Retired `Watch` stream handler; kept as a minimal stub while `.timers` and
//! `occupancy::hook_events` reference it.

use crate::occupancy::Occupancy;
use anyhow::Result;
use beep_proto::node::{LinkTx, agent::SessionsReply};
use tokio::time::{Instant, sleep_until};

pub(crate) async fn serve(mut tx: LinkTx, occupancy: &Occupancy) -> Result<()> {
    let _ = occupancy.hook_events();
    sleep_until(Instant::now()).await;
    tx.send(&SessionsReply::Error {
        message: "session watch is no longer served".into(),
    })
    .await?;
    tx.finish().await
}
