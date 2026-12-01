//! Git LFS objects that commits from a peer need: which ones are missing
//! here, and writing one that arrives. Git LFS itself would ask the remote's
//! LFS server, which may not have them.

use super::{GIT, Oid, Repo, is_hex};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fmt, path::PathBuf, str::FromStr};
use tempfile::TempPath;
use tokio::{fs::File, io::AsyncWriteExt, task::spawn_blocking};

/// What `git lfs ls-files --json` says.
#[derive(Deserialize)]
struct Listed {
    #[serde(default)]
    files: Vec<ListedFile>,
}

#[derive(Deserialize)]
struct ListedFile {
    oid: String,
    size: u64,
}

/// A Git LFS object name: the SHA-256 of its content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub(in crate::files::sync) struct LfsOid(#[serde(with = "serde_bytes")] [u8; 32]);

impl FromStr for LfsOid {
    type Err = anyhow::Error;

    fn from_str(text: &str) -> Result<Self> {
        if text.len() != 64 || !is_hex(text) {
            bail!("invalid Git LFS object id");
        }

        let mut bytes = [0; 32];
        hex::decode_to_slice(text, &mut bytes)?;
        Ok(Self(bytes))
    }
}

impl fmt::Display for LfsOid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&hex::encode(self.0))
    }
}

impl Repo {
    /// Where Git LFS keeps `oid`: `.git/lfs/objects/ab/cd/abcd…`.
    pub(in crate::files::sync) fn lfs_path(&self, oid: LfsOid) -> PathBuf {
        let name = oid.to_string();
        self.root
            .join(GIT)
            .join("lfs")
            .join("objects")
            .join(&name[..2])
            .join(&name[2..4])
            .join(name)
    }

    /// The LFS objects in `commit`'s tree that are not here, with their
    /// sizes, when `branch` is the one checked out: others are not checked
    /// out. Empty where Git LFS is not installed.
    pub(in crate::files::sync) fn lfs_missing(
        &self,
        commit: Oid,
        branch: &str,
    ) -> BTreeMap<LfsOid, u64> {
        if self.head_ref().as_deref() != Some(branch) {
            return BTreeMap::new();
        }

        let listed = self
            .run(&["lfs", "ls-files", "--json", &commit.to_string()])
            .and_then(|output| Ok(serde_json::from_slice::<Listed>(&output.stdout)?));
        let listed = match listed {
            Ok(listed) => listed,
            Err(e) => {
                log::debug!("no Git LFS files listed: {e:#}");
                return BTreeMap::new();
            }
        };

        listed
            .files
            .into_iter()
            .filter_map(|file| Some((file.oid.parse().ok()?, file.size)))
            .filter(|(oid, _)| !self.lfs_path(*oid).exists())
            .collect()
    }

    /// A file for `oid` to arrive in, beside the objects so it moves in whole.
    pub(in crate::files::sync) fn incoming_lfs(
        &self,
        oid: LfsOid,
        size: u64,
    ) -> Result<IncomingLfs> {
        let tmp = self.root.join(GIT).join("lfs").join("tmp");
        std::fs::create_dir_all(&tmp)?;
        let file = tempfile::Builder::new()
            .prefix("beep-")
            .tempfile_in(tmp)
            .context("making room for a Git LFS object")?;
        let (file, temp) = file.into_parts();
        Ok(IncomingLfs {
            oid,
            path: self.lfs_path(oid),
            temp,
            file: File::from_std(file),
            hash: Sha256::new(),
            size,
            written: 0,
        })
    }
}

/// An LFS object as it arrives. Dropped before `finish`, it leaves nothing.
pub(in crate::files::sync) struct IncomingLfs {
    oid: LfsOid,
    path: PathBuf,
    temp: TempPath,
    file: File,
    hash: Sha256,
    size: u64,
    written: u64,
}

impl IncomingLfs {
    pub(in crate::files::sync) async fn write(&mut self, bytes: &[u8]) -> Result<()> {
        self.written = self.written.saturating_add(bytes.len() as u64);
        ensure!(
            self.written <= self.size,
            "Git LFS object {} is larger than its pointer says",
            self.oid
        );
        self.hash.update(bytes);
        self.file.write_all(bytes).await?;
        Ok(())
    }

    /// Moves the object in when its content matches its name.
    pub(in crate::files::sync) async fn finish(mut self) -> Result<()> {
        let got: [u8; 32] = self.hash.finalize().into();
        ensure!(
            self.written == self.size && got == self.oid.0,
            "Git LFS object {} arrived with other content",
            self.oid
        );

        self.file.flush().await?;
        drop(self.file);
        let (temp, path) = (self.temp, self.path);
        spawn_blocking(move || -> Result<()> {
            std::fs::create_dir_all(path.parent().context("Git LFS object path")?)?;
            temp.persist(&path).context("moving in a Git LFS object")?;
            Ok(())
        })
        .await?
    }
}
