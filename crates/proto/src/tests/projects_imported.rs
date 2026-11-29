use super::*;
use serde_json::json;
use std::time::{Duration, UNIX_EPOCH};

fn imported() -> ImportedProject {
    ImportedProject {
        project: "org/repo".into(),
        url: "https://example.test/org/repo".into(),
        machine_id: "m1".into(),
        machine_name: "build-box".into(),
        folder: "/srv/project".into(),
        cloned: true,
        imported_at: UNIX_EPOCH + Duration::from_millis(1234),
        display_name: Some("Repo".into()),
    }
}

/// The window reads these fields of a project row by these names.
#[test]
fn a_project_row_keeps_the_names_the_window_reads() {
    assert_eq!(
        serde_json::to_value(imported()).unwrap(),
        json!({
            "name": "org/repo",
            "display_name": "Repo",
            "url": "https://example.test/org/repo",
            "machine_id": "m1",
            "machine_name": "build-box",
            "folder": "/srv/project",
            "cloned": true,
            "imported_at": 1234,
        })
    );
}

#[test]
fn a_created_project_lists_its_rows_the_same_way() {
    let created = CreatedProject {
        project: "org/repo".into(),
        url: "https://example.test/org/repo".into(),
        imported: vec![imported()],
        failed: Vec::new(),
    };
    let value = serde_json::to_value(created).unwrap();

    assert_eq!(value["url"], "https://example.test/org/repo");
    assert_eq!(value["imported"][0]["name"], "org/repo");
    assert_eq!(value["failed"], json!([]));
}
