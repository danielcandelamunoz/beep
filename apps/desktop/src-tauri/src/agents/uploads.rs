//! Files the window uploads to a machine: this app serves them as iroh-blobs
//! and the machine's node fetches them, so a big file moves in one request
//! and a cut link resumes. Only the node an upload names may fetch it, and
//! only that file, for as long as the upload runs.

mod gate;

use super::file_cache::FileCache;
use beep_node::files::grants::Grants;
use beep_proto::node::agent::UPLOAD_ALPN;
use iroh::protocol::{AcceptError, ProtocolHandler, RouterBuilder};
use std::{fmt, path::PathBuf, sync::Arc};

/// What the app keeps of its uploads: the store they are served from and the
/// grants that let a node fetch them.
pub(crate) struct Uploads {
    pub(crate) cache: Arc<FileCache>,
    pub(crate) grants: Arc<Grants>,
}

/// Serves the app's blobs on `UPLOAD_ALPN`.
#[derive(Clone)]
pub(crate) struct UploadServer {
    cache: Arc<FileCache>,
}

impl Uploads {
    /// The uploads of an app whose files are kept in `dir`. Runs inside a
    /// Tokio runtime: the gate is a task.
    pub(crate) fn new(dir: PathBuf) -> Self {
        let grants = Arc::new(Grants::new());
        let cache = Arc::new(FileCache::new(dir, gate::events(grants.clone())));
        Self { cache, grants }
    }

    pub(crate) fn server(&self) -> UploadServer {
        UploadServer {
            cache: self.cache.clone(),
        }
    }
}

impl fmt::Debug for UploadServer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UploadServer").finish_non_exhaustive()
    }
}

impl UploadServer {
    /// `router` with the upload protocol added.
    pub(crate) fn add_to(&self, router: RouterBuilder) -> RouterBuilder {
        router.accept(UPLOAD_ALPN, self.clone())
    }
}

impl ProtocolHandler for UploadServer {
    async fn accept(&self, connection: iroh::endpoint::Connection) -> Result<(), AcceptError> {
        // A store that does not open closes the connection.
        let blobs = self.cache.protocol().await.map_err(|e| AcceptError::from_boxed(e.into()))?;
        blobs.accept(connection).await
    }
}

#[cfg(test)]
#[path = "../tests/agents_uploads.rs"]
mod tests;
