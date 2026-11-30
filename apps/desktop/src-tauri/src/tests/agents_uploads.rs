use super::*;
use beep_mesh::transport_config;
use iroh::{Endpoint, SecretKey, endpoint::presets, protocol::Router};
use iroh_blobs::{Hash, HashAndFormat, store::mem::MemStore};
use tempfile::TempDir;

async fn bind() -> Endpoint {
    Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::generate())
        .transport_config(transport_config())
        .bind()
        .await
        .expect("an endpoint binds")
}

/// The app's uploads served from an endpoint, with a blob of `data` kept in
/// them by a tag.
async fn serving(dir: &TempDir, data: &[u8]) -> (Uploads, Endpoint, Router, Hash) {
    let app = bind().await;
    let uploads = Uploads::new(dir.path().to_owned());
    let router = uploads
        .server()
        .add_to(Router::builder(app.clone()))
        .spawn();
    let tag = uploads
        .cache
        .fs_store()
        .await
        .expect("the store opens")
        .blobs()
        .add_bytes(data.to_vec())
        .temp_tag()
        .await
        .expect("added");
    let hash = tag.hash();
    // The tag must outlive the test: the store is dropped with it.
    std::mem::forget(tag);
    (uploads, app, router, hash)
}

/// Whether `node` fetched `hash` from `app`.
async fn fetched(node: &Endpoint, app: &Endpoint, hash: Hash) -> bool {
    let store = MemStore::new();

    match node.connect(app.addr(), UPLOAD_ALPN).await {
        Ok(connection) => store
            .remote()
            .fetch(connection, HashAndFormat::raw(hash))
            .await
            .is_ok(),
        Err(_) => false,
    }
}

#[tokio::test]
async fn only_the_node_with_a_grant_fetches_only_the_granted_blob() {
    let dir = TempDir::new().expect("a temp folder");
    let data = b"upload".repeat(50_000);
    let (uploads, app, _router, hash) = serving(&dir, &data).await;
    let other = uploads
        .cache
        .fs_store()
        .await
        .expect("the store opens")
        .blobs()
        .add_bytes(b"not granted".to_vec())
        .await
        .expect("added")
        .hash;
    let (node, stranger) = (bind().await, bind().await);

    assert!(!fetched(&node, &app, hash).await, "no grant yet");

    let grant = uploads.grants.grant(node.id(), HashAndFormat::raw(hash));
    assert!(!fetched(&stranger, &app, hash).await, "another peer");
    assert!(!fetched(&node, &app, other).await, "another blob");
    assert!(fetched(&node, &app, hash).await);
    assert_eq!(*grant.sent().borrow(), data.len() as u64);

    drop(grant);
    assert!(!fetched(&node, &app, hash).await, "the grant is gone");
}
