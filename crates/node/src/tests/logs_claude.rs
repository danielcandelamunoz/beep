use super::*;

#[tokio::test]
async fn sessions_show_once_the_projects_folder_appears() {
    let id = "0f3c2a9e-1111-4222-8333-944455556666";
    let root = tempfile::tempdir().expect("a temp folder");
    let store = Store::locate_in(root.path());
    let listed = store.list(10, None, HashMap::new()).await;
    assert!(listed.expect("an empty list").is_empty());
    let project = root.path().join("projects/-srv-project");
    std::fs::create_dir_all(&project).expect("folders");
    let line = r#"{"type":"user","cwd":"/srv/project","timestamp":"2026-11-02T10:00:00.000Z","message":{"role":"user","content":"hi"}}"#;
    std::fs::write(project.join(format!("{id}.jsonl")), format!("{line}\n")).expect("a transcript");
    let listed = store.list(10, None, HashMap::new()).await;
    assert_eq!(listed.expect("a list").len(), 1);
}
