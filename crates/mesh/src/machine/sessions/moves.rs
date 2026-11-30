use super::{NodeWork, READ_TIMEOUT, Reading, Sessions, once, work_reply};
use crate::{
    MeshError, PeerClient,
    machine::{said, unexpected},
};
use beep_proto::SessionId;
use beep_proto::node::agent::{MoveProgress, SessionsReply, SessionsRequest, Worktree};

/// What a node says of a session's move to it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MoveState {
    Known(MoveProgress),
    /// The node knows of no such move.
    Unknown,
    /// The node is from before moves: it cannot take a session.
    NeedsUpdate,
}

/// How the move of `session` to the node stands, as the node says.
pub async fn move_progress(node: &PeerClient, session: &SessionId) -> Result<MoveState, MeshError> {
    let request = SessionsRequest::MoveProgress {
        session: session.clone(),
    };

    match node
        .sessions(request, Reading::Followed, READ_TIMEOUT)
        .await
    {
        Ok(SessionsReply::Moving {
            progress: Some(progress),
        }) => Ok(MoveState::Known(progress)),
        Ok(SessionsReply::Moving { progress: None }) => Ok(MoveState::Unknown),
        // A node from before moves says it does not serve them...
        Ok(SessionsReply::Error { message }) if message.starts_with("this node does not serve") => {
            Ok(MoveState::NeedsUpdate)
        }
        Ok(SessionsReply::Error { message }) => Err(said(message)),
        Ok(other) => Err(unexpected(&other)),
        // ...or closes the stream.
        Err(MeshError::Link(e)) => {
            tracing::debug!("node did not answer a move request; error={e:#}");
            Ok(MoveState::NeedsUpdate)
        }
        Err(e) => Err(e),
    }
}

/// The worktrees of the repository holding `folder` on the node; none when
/// it is not in one. With `session`, each says whether that session made it.
pub async fn worktrees(
    node: &PeerClient,
    folder: &str,
    session: Option<&SessionId>,
) -> Result<NodeWork<Vec<Worktree>>, MeshError> {
    let request = SessionsRequest::Worktrees {
        folder: folder.to_owned(),
        session: session.cloned(),
    };
    work_reply!(once(node, request).await?, SessionsReply::Worktrees { worktrees } => worktrees)
}
