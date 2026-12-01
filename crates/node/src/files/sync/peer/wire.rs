//! What a sync peer says to another: the requests and replies of a pull, and
//! the pull of a Git pack.

use super::super::gitdir::BranchTip;
use super::super::{
    gitdir::{Checkout, IncomingLfs, LfsOid, Oid, Repo},
    map::{Entry, Replica},
    parts::STALL,
    project::Shared,
};
use anyhow::{Context, Result, bail};
use beep_mesh::OPEN_TIMEOUT;
use beep_proto::node::link;
use iroh::endpoint::Connection;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, time::Duration};
use tokio::{io::AsyncWriteExt, task::spawn_blocking, time::timeout};

/// How long a Git object transfer waits for its first chunk, then for each
/// next one.
const FIRST_CHUNK: Duration = Duration::from_secs(300);
/// The largest Git pack one transfer takes.
const MAX_PACK: u64 = 2 << 30;
/// The most LFS objects one request asks for.
pub(super) const MAX_LFS_OIDS: usize = 1000;

/// Sent as compact msgpack, like the node link, so a field is added only at
/// the end with `#[serde(default)]`. The same goes for `Reply`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub(super) enum Request {
    /// Sends `project`'s changes after `since`, when `replica` is the
    /// peer's replica, or all of them, then each change as it happens.
    Pull {
        project: String,
        replica: Replica,
        since: u64,
        #[serde(default)]
        copy_git: bool,
    },
    GitObjects {
        project: String,
        commit: Oid,
        branch: String,
        have: Option<Oid>,
        /// More commits the puller has, beyond `have`, for the pack to leave out.
        #[serde(default)]
        haves: Vec<Oid>,
    },
    /// The branch catalogue reply is sent only in response to this request.
    PullBranches {
        project: String,
        replica: Replica,
        since: u64,
        copy_git: bool,
    },
    BranchObjects {
        project: String,
        commit: Oid,
        branch: String,
        have: Option<Oid>,
        #[serde(default)]
        haves: Vec<Oid>,
    },
    /// The Git LFS objects of commits just received. Older peers do not
    /// know it, and the puller's Git LFS asks its server instead.
    LfsObjects { project: String, oids: Vec<LfsOid> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub(super) enum Reply {
    /// Sent first: the commit the peer's checkout is at, if it has one.
    Head {
        commit: Option<Oid>,
        /// The peer's last change the puller lacks, if any: the puller has
        /// all the peer had once its changes reach it. Peers before this
        /// field leave it out.
        #[serde(default)]
        behind: Option<u64>,
        #[serde(default)]
        has_git: bool,
        #[serde(default)]
        branch: Option<String>,
    },
    /// Changes of `replica` up to its change `upto`.
    Changes {
        replica: Replica,
        entries: Vec<Entry>,
        upto: u64,
        checkout: Checkout,
    },
    Refused {
        message: String,
    },
    GitChunk {
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
    },
    GitDone,
    Branches {
        tips: Vec<BranchTip>,
    },
    /// Starts an LFS object, whose content follows in `GitChunk`s; one this
    /// peer lacks is left out. `GitDone` ends them all.
    LfsObject {
        oid: LfsOid,
    },
}

#[derive(Clone, Copy)]
pub(super) enum ObjectScope {
    Checkout,
    Branch,
}

pub(super) struct ObjectWant {
    pub(super) commit: Oid,
    pub(super) branch: String,
    /// Commits the puller has, the closest first.
    pub(super) haves: Vec<Oid>,
    pub(super) scope: ObjectScope,
}

pub(super) async fn receive_objects(
    connection: &Connection,
    shared: &Shared,
    want: ObjectWant,
) -> Result<()> {
    let (send, recv) = timeout(OPEN_TIMEOUT, connection.open_bi())
        .await
        .context("The Git object transfer did not start")??;
    let (mut tx, mut rx) = link(send, recv);
    let ObjectWant {
        commit,
        branch,
        haves,
        scope,
    } = want;
    let checkout = branch.clone();
    // Peers before `haves` read only `have`: the closest commit.
    let mut haves = haves.into_iter();
    let have = haves.next();
    let haves = haves.collect();
    let request = match scope {
        ObjectScope::Checkout => Request::GitObjects {
            project: shared.name().to_owned(),
            commit,
            branch,
            have,
            haves,
        },
        ObjectScope::Branch => Request::BranchObjects {
            project: shared.name().to_owned(),
            commit,
            branch,
            have,
            haves,
        },
    };
    tx.send(&request).await?;

    let root = shared.root().to_owned();
    let (repo, pack) = spawn_blocking(move || -> Result<_> {
        let repo = Repo::open(&root).context("Git checkout is unavailable")?;
        let pack = repo.incoming_pack()?;
        Ok((repo, pack))
    })
    .await??;
    let mut file = tokio::fs::File::create(pack.received()).await?;
    let mut total = 0u64;

    loop {
        // Git writes nothing until it has counted and compressed the
        // objects, which takes long for a big pack.
        let wait = if total == 0 { FIRST_CHUNK } else { STALL };
        let reply = timeout(wait, rx.recv::<Reply>())
            .await
            .context("The Git object transfer stalled")??;

        match reply {
            Some(Reply::GitChunk { bytes }) => {
                total = total
                    .checked_add(bytes.len() as u64)
                    .context("Git pack too large")?;
                if total > MAX_PACK {
                    bail!("Git pack exceeds the transfer limit");
                }

                file.write_all(&bytes).await?;
            }
            Some(Reply::GitDone) => break,
            Some(Reply::Refused { message }) => bail!("{message}"),
            _ => bail!("The peer did not complete the Git pack"),
        }
    }

    file.flush().await?;
    drop(file);
    // Indexing runs to its end even when the pull is dropped meanwhile, so
    // Git never leaves a half-written pack of its own.
    let missing = spawn_blocking(move || -> Result<_> {
        repo.index_pack(&pack)?;
        Ok(repo.lfs_missing(commit, &checkout))
    })
    .await??;

    // Git LFS on this machine asks its server for whatever is still missing.
    if let Err(e) = receive_lfs(connection, shared, missing).await {
        log::info!("{}: Git LFS objects did not come: {e:#}", shared.name());
    }

    Ok(())
}

async fn receive_lfs(
    connection: &Connection,
    shared: &Shared,
    missing: BTreeMap<LfsOid, u64>,
) -> Result<()> {
    let oids: Vec<_> = missing.keys().copied().collect();

    for oids in oids.chunks(MAX_LFS_OIDS) {
        let (send, recv) = timeout(OPEN_TIMEOUT, connection.open_bi())
            .await
            .context("The Git LFS transfer did not start")??;
        let (mut tx, mut rx) = link(send, recv);
        tx.send(&Request::LfsObjects {
            project: shared.name().to_owned(),
            oids: oids.to_vec(),
        })
        .await?;

        let mut incoming = None;

        loop {
            let reply = timeout(STALL, rx.recv::<Reply>())
                .await
                .context("The Git LFS transfer stalled")??;

            match reply {
                Some(Reply::LfsObject { oid }) if oids.contains(&oid) => {
                    finish_lfs(incoming.take()).await?;
                    let size = missing[&oid];
                    let root = shared.root().to_owned();
                    incoming = Some(
                        spawn_blocking(move || {
                            Repo::open(&root)
                                .context("Git checkout is unavailable")?
                                .incoming_lfs(oid, size)
                        })
                        .await??,
                    );
                }
                Some(Reply::GitChunk { bytes }) => {
                    incoming
                        .as_mut()
                        .context("Git LFS content without its object")?
                        .write(&bytes)
                        .await?
                }
                Some(Reply::GitDone) => break,
                Some(Reply::Refused { message }) => bail!("{message}"),
                _ => bail!("The peer did not complete the Git LFS objects"),
            }
        }

        finish_lfs(incoming).await?;
    }

    Ok(())
}

async fn finish_lfs(incoming: Option<IncomingLfs>) -> Result<()> {
    match incoming {
        Some(incoming) => incoming.finish().await,
        None => Ok(()),
    }
}

#[cfg(test)]
#[path = "../../../tests/files_sync_peer.rs"]
mod tests;
