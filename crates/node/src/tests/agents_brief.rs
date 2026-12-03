use super::*;
use std::fs;

#[test]
fn has_native_build_detects_markers_and_stops_at_git_root() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();

    assert!(!has_native_build(root));

    // A Cargo.toml above a nested git repository does not bleed into it.
    fs::write(root.join("Cargo.toml"), "[package]\n").unwrap();
    let nested = root.join("nested");
    fs::create_dir_all(nested.join(".git")).unwrap();
    let sub = nested.join("src");
    fs::create_dir_all(&sub).unwrap();
    assert!(!has_native_build(&sub));

    // A marker inside the checkout is found from nested subdirectories.
    fs::write(nested.join("CMakeLists.txt"), "").unwrap();
    assert!(has_native_build(&sub));
}
